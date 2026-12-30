/** @file Browser-local widget preferences and accessible within-group reordering. */

let outdoorGridColumns = 3;
/** Keep outdoor instruments together while retaining their independent layout settings. */
function weatherTileGroup(key: string): string {
  return ['tempf', 'windspeedmph', 'dailyrainin', 'humidity', 'baromrelin', 'uv', 'solarradiation'].includes(key)
    ? 'outdoor' : 'rooms';
}
const widgetLayoutList = requiredElement<HTMLUListElement>('#widget-layout-list');
const resetWidgetsButton = requiredElement<HTMLButtonElement>('#reset-widgets');
const widgetLayoutKey = 'stationview-widget-layout';
const legacyWidgetLayoutKey = 'weatherpi-widget-layout';
let widgetOrder: string[] = [];
let hiddenWidgetKeys = new Set<string>();
let widgetLayoutSignature = '';

/** Validate saved widget keys and remove duplicates while preserving their stored order. */
function storedWidgetKeys(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((key): key is string => typeof key === 'string'))] : [];
}

/** Restore or migrate browser layout preferences and wire column selection and reset controls. */
function setupWidgetLayout() {
  try {
    // Carry existing layouts across the product rename and prefer an already-saved StationView layout.
    const current = localStorage.getItem(widgetLayoutKey);
    const saved = current ?? localStorage.getItem(legacyWidgetLayoutKey);
    const stored: unknown = JSON.parse(saved ?? 'null');
    if (stored && typeof stored === 'object') {
      if (current === null) {
        localStorage.setItem(widgetLayoutKey, saved!);
      }
      widgetOrder = 'order' in stored ? storedWidgetKeys(stored.order) : [];
      hiddenWidgetKeys = new Set('hidden' in stored ? storedWidgetKeys(stored.hidden) : []);
      if ('outdoorColumns' in stored && [1, 2, 3, 4].includes(Number(stored.outdoorColumns))) {
        outdoorGridColumns = Number(stored.outdoorColumns);
      }
    }
  } catch {
    // Widgets are still configurable for this visit when storage is unavailable.
  }

  const columns = requiredElement<HTMLSelectElement>('#outdoor-grid-columns');
  columns.value = String(outdoorGridColumns);
  columns.addEventListener('change', () => {
    outdoorGridColumns = Number(columns.value);
    saveWidgetLayout();
    renderVisualConditions();
  });

  resetWidgetsButton.addEventListener('click', () => {
    widgetOrder = [];
    outdoorGridColumns = 3;
    columns.value = '3';
    hiddenWidgetKeys.clear();
    try { localStorage.removeItem(widgetLayoutKey); localStorage.removeItem(legacyWidgetLayoutKey); } catch {}
    renderVisualConditions();
    widgetLayoutList.querySelector('input')?.focus();
    void refreshWidgetHistory();
  });
}

/** Persist widget order, visibility, and outdoor column count when browser storage permits. */
function saveWidgetLayout() {
  try {
    localStorage.setItem(widgetLayoutKey, JSON.stringify({ order: widgetOrder, hidden: [...hiddenWidgetKeys], outdoorColumns: outdoorGridColumns }));
  } catch {
    // Keep the layout in memory if the browser blocks saving it.
  }
}

/** Merge saved ordering with discovered tiles, retaining separate outdoor and indoor groups. */
function orderWeatherTiles(defaults: WeatherTile[]): WeatherTile[] {
  // Consume recognized saved keys first, then append newly discovered widgets in their default order.
  const remaining = new Map(defaults.map(group => [group.key, group]));
  const order: WeatherTile[] = [];
  for (const key of widgetOrder) {
    const group = remaining.get(key);
    if (group) {
      order.push(group);
      remaining.delete(key);
    }
  }
  const combined = order.concat([...remaining.values()]);
  return ['outdoor', 'rooms'].flatMap(group => combined.filter(tile => weatherTileGroup(tile.key) === group));
}

/** Active pointer reorder state, including group-local insertion targets and pending scroll frame. */
interface WidgetDrag {
  pointerId: number;
  key: string;
  title: string;
  keys: string[];
  row: HTMLElement;
  remaining: HTMLElement[];
  destination: number;
  clientY: number;
  indicator?: HTMLElement;
  frame?: number;
}

let widgetDrag: WidgetDrag | undefined;
const widgetOrderStatus = requiredElement<HTMLElement>('#widget-order-status');

/**
 * Move a widget within its group, persist the order, and announce its new position.
 * @param keys - Current ordered keys in the widget group.
 * @param key - Widget to move.
 * @param destination - Zero-based index in the resulting group order.
 * @param title - Display label for the accessible announcement.
 * @returns Whether a valid move changed the order.
 */
function moveWidget(keys: string[], key: string, destination: number, title: string): boolean {
  const index = keys.indexOf(key);
  if (index < 0 || destination < 0 || destination >= keys.length || destination === index) return false;
  const reordered = [...keys];
  reordered.splice(index, 1);
  reordered.splice(destination, 0, key);
  // Retain saved keys outside this group, including widgets absent from current readings.
  widgetOrder = reordered.concat(widgetOrder.filter(saved => !reordered.includes(saved)));
  saveWidgetLayout();
  renderVisualConditions();
  widgetOrderStatus.textContent = title + ' moved to position ' + (destination + 1) + ' of ' + keys.length + '.';
  return true;
}

/** Choose an insertion point from row midpoints and update its visual drop indicator. */
function positionWidgetDrop(drag: WidgetDrag) {
  drag.indicator?.removeAttribute('data-widget-drop');
  const next = drag.remaining.findIndex(row => {
    const rect = row.getBoundingClientRect();
    return drag.clientY < rect.top + rect.height / 2;
  });
  drag.destination = next < 0 ? drag.remaining.length : next;
  drag.indicator = undefined;
  if (drag.destination === drag.keys.indexOf(drag.key)) return;
  drag.indicator = next < 0 ? drag.remaining.at(-1) : drag.remaining[next];
  if (drag.indicator) drag.indicator.dataset.widgetDrop = next < 0 ? 'after' : 'before';
}

/** Scroll near dialog edges while a drag remains active and scrolling can still advance. */
function scrollDuringWidgetDrag(drag: WidgetDrag) {
  drag.frame = undefined;
  if (widgetDrag !== drag) return;
  const scroller = widgetLayoutList.closest<HTMLElement>('.configuration-body');
  if (!scroller) return;
  const bounds = scroller.getBoundingClientRect();
  const delta = drag.clientY < bounds.top + 32 ? -8 : drag.clientY > bounds.bottom - 32 ? 8 : 0;
  if (!delta) return;
  const previous = scroller.scrollTop;
  scroller.scrollTop += delta;
  if (scroller.scrollTop === previous) return;
  positionWidgetDrop(drag);
  drag.frame = requestAnimationFrame(() => scrollDuringWidgetDrag(drag));
}

/** Clear drag feedback and animation state, optionally committing the proposed move. */
function finishWidgetDrag(commit: boolean) {
  const drag = widgetDrag;
  if (!drag) return;
  widgetDrag = undefined;
  if (drag.frame !== undefined) cancelAnimationFrame(drag.frame);
  drag.indicator?.removeAttribute('data-widget-drop');
  drag.row.classList.remove('widget-dragging');
  if (!commit || !moveWidget(drag.keys, drag.key, drag.destination, drag.title)) {
    renderVisualConditions();
  }
}

/** Attach pointer dragging and arrow-key reordering constrained to the supplied widget group. */
function attachWidgetReorder(handle: HTMLButtonElement, row: HTMLLIElement, key: string, title: string, keys: string[]) {
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || widgetDrag) return;
    const remaining = Array.from(widgetLayoutList.querySelectorAll<HTMLElement>('[data-widget-key]'))
      .filter(item => item !== row && keys.includes(item.dataset.widgetKey!));
    widgetDrag = {
      pointerId: event.pointerId, key, title, keys, row, remaining,
      destination: keys.indexOf(key), clientY: event.clientY
    };
    row.classList.add('widget-dragging');
    handle.focus({ preventScroll: true });
    // Continue receiving drag events when the pointer leaves the small handle.
    handle.setPointerCapture?.(event.pointerId);
  });

  handle.addEventListener('pointermove', event => {
    const drag = widgetDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.clientY = event.clientY;
    positionWidgetDrop(drag);
    if (drag.frame === undefined) drag.frame = requestAnimationFrame(() => scrollDuringWidgetDrag(drag));
  });

  handle.addEventListener('pointerup', event => {
    const drag = widgetDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.clientY = event.clientY;
    positionWidgetDrop(drag);
    finishWidgetDrag(true);
  });

  const cancel = (event: PointerEvent) => {
    if (widgetDrag?.pointerId === event.pointerId) finishWidgetDrag(false);
  };
  handle.addEventListener('pointercancel', cancel);
  handle.addEventListener('lostpointercapture', cancel);
  handle.addEventListener('keydown', event => {
    if (event.key === 'Escape' && widgetDrag) {
      event.preventDefault();
      finishWidgetDrag(false);
      return;
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const offset = event.key === 'ArrowUp' ? -1 : 1;
    moveWidget(keys, key, keys.indexOf(key) + offset, title);
  });
}


/** Update configuration rows only when layout content changes, restoring the active control. */
function renderWidgetLayout(groups: WeatherTile[]) {
  // Replacing rows mid-drag would detach the captured handle and invalidate drop geometry.
  if (widgetDrag) return;
  const rows = groups.map(group => ({
    key: group.key, title: displayedMetricLabel(group.key, group.title), hidden: hiddenWidgetKeys.has(group.key)
  }));
  const signature = JSON.stringify(rows);
  resetWidgetsButton.disabled = widgetOrder.length === 0 && hiddenWidgetKeys.size === 0 && outdoorGridColumns === 3;
  // Keep settings controls stable during unchanged weather polls so focus and checkbox interaction survive.
  if (signature === widgetLayoutSignature) return;
  widgetLayoutSignature = signature;

  const focused = document.activeElement;
  const activeRow = focused instanceof HTMLElement && widgetLayoutList.contains(focused)
    ? focused.closest<HTMLElement>('[data-widget-key]') : null;
  const focusKey = activeRow?.dataset.widgetKey;
  const focusAction = focused instanceof HTMLElement ? focused.dataset.widgetAction : undefined;
  let nextFocus: HTMLElement | undefined;
  const fragment = document.createDocumentFragment();

  let previousGroup = '';
  for (const item of rows) {
    const group = weatherTileGroup(item.key);
    const keys = rows.filter(row => weatherTileGroup(row.key) === group).map(row => row.key);
    if (group !== previousGroup) {
      fragment.append(element('li', 'widget-settings-group', group === 'outdoor' ? 'Outdoor grid' : 'Indoor'));
      previousGroup = group;
    }
    const row = element('li', 'widget-layout-row');
    row.dataset.widgetKey = item.key;
    const label = element('label', 'widget-visibility');
    const toggle = element('input', 'check theme-primary');
    toggle.type = 'checkbox';
    toggle.checked = !item.hidden;
    toggle.dataset.widgetAction = 'visibility';
    toggle.setAttribute('aria-label', 'Show ' + item.title);
    label.append(toggle, element('span', '', item.title));
    toggle.addEventListener('change', () => {
      if (toggle.checked) hiddenWidgetKeys.delete(item.key);
      else hiddenWidgetKeys.add(item.key);
      saveWidgetLayout();
      renderVisualConditions();
      void refreshWidgetHistory();
    });
    row.append(label);

    const handle = element('button', 'widget-drag-handle');
    handle.type = 'button';
    handle.dataset.widgetAction = 'drag';
    handle.setAttribute('aria-label', 'Reorder ' + item.title);
    handle.setAttribute('aria-describedby', 'widget-layout-help');
    const grip = element('span', 'bootstrap-action-icon icon-grip');
    grip.setAttribute('aria-hidden', 'true');
    handle.append(grip);
    attachWidgetReorder(handle, row, item.key, item.title, keys);
    row.append(handle);
    if (focusKey === item.key) nextFocus = focusAction === 'drag' ? handle : toggle;
    fragment.append(row);
  }

  widgetLayoutList.replaceChildren(fragment);
  nextFocus?.focus({ preventScroll: true });
}
