/** @file Configuration dialog interaction and server-persisted station settings. */

const configurationDialog = requiredElement<HTMLDialogElement>('#configuration');
const configurationGear = requiredElement<HTMLButtonElement>('#open-configuration');
const configurationClose = requiredElement<HTMLButtonElement>('[data-close-configuration]', configurationDialog);

const configurationModal = new bootstrap.Dialog(configurationDialog, { backdrop: 'static' });
configurationGear.addEventListener('click', () => { void configurationModal.show(); });
configurationClose.addEventListener('click', () => { void configurationModal.hide(); });
configurationDialog.addEventListener('close', () => configurationGear.focus());

const configurationHeader = requiredElement<HTMLElement>('.configuration-heading', configurationDialog);
let configurationDrag: { pointerId: number; offsetX: number; offsetY: number } | undefined;

/** Keep the draggable dialog visible after dragging or resizing the window. */
function positionConfiguration(left: number, top: number) {
  // Use viewport coordinates consistently with the fixed-position dialog and pointer events.
  const bounds = configurationDialog.getBoundingClientRect();
  configurationDialog.style.left = Math.max(0, Math.min(left, window.innerWidth - bounds.width)) + 'px';
  configurationDialog.style.top = Math.max(0, Math.min(top, window.innerHeight - bounds.height)) + 'px';
}

configurationHeader.addEventListener('pointerdown', event => {
  if (event.button !== 0 || configurationDrag || (event.target instanceof Element && event.target.closest('button'))) {
    return;
  }
  // Use viewport coordinates consistently with the fixed-position dialog and pointer events.
  const bounds = configurationDialog.getBoundingClientRect();
  configurationDialog.style.position = 'fixed';
  configurationDialog.style.margin = '0';
  configurationDialog.style.right = 'auto';
  configurationDialog.style.bottom = 'auto';
  positionConfiguration(bounds.left, bounds.top);
  configurationDrag = { pointerId: event.pointerId, offsetX: event.clientX - bounds.left, offsetY: event.clientY - bounds.top };
  configurationHeader.setPointerCapture?.(event.pointerId);
  configurationHeader.classList.add('dragging');
  event.preventDefault();
});
configurationHeader.addEventListener('pointermove', event => {
  if (configurationDrag?.pointerId !== event.pointerId) {
    return;
  }
  positionConfiguration(event.clientX - configurationDrag.offsetX, event.clientY - configurationDrag.offsetY);
});
/** End only the active pointer drag, including cancellation and lost pointer capture. */
function finishConfigurationDrag(event: PointerEvent) {
  if (configurationDrag?.pointerId === event.pointerId) {
    configurationDrag = undefined;
    configurationHeader.classList.remove('dragging');
  }
}
configurationHeader.addEventListener('pointerup', finishConfigurationDrag);
configurationHeader.addEventListener('pointercancel', finishConfigurationDrag);
configurationHeader.addEventListener('lostpointercapture', finishConfigurationDrag);
configurationDialog.addEventListener('close', () => {
  configurationDrag = undefined;
  configurationHeader.classList.remove('dragging');
  for (const property of ['position', 'margin', 'left', 'top', 'right', 'bottom']) {
    configurationDialog.style.removeProperty(property);
  }
});
window.addEventListener('resize', () => {
  if (configurationDialog.open && configurationDialog.style.left) {
    // Use viewport coordinates consistently with the fixed-position dialog and pointer events.
    const bounds = configurationDialog.getBoundingClientRect();
    positionConfiguration(bounds.left, bounds.top);
  }
});

const defaultStationModel = 'WS-2902';
const stationModelForm = requiredElement<HTMLFormElement>('#station-model-form');
const stationModelInput = requiredElement<HTMLInputElement>('#station-model');
const stationModelLabel = requiredElement<HTMLElement>('#station-model-label');
const stationModelStatus = requiredElement<HTMLElement>('#station-model-status');
let currentStationModel = defaultStationModel;
let savingStationModel = false;

/** Refresh the shared model label while preserving an unfinished edit. */
function applyStationModel(model: string) {
  stationModelLabel.textContent = 'AMBIENT WEATHER ' + model;
  if (!savingStationModel && stationModelInput.value === currentStationModel) {
    stationModelInput.value = model;
  }
  currentStationModel = model;
}

stationModelForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (savingStationModel) {
    return;
  }
  const model = stationModelInput.value.trim() || defaultStationModel;
  const button = requiredElement<HTMLButtonElement>('button', stationModelForm);
  savingStationModel = true;
  button.disabled = true;
  try {
    const response = await fetch('/api/settings', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model })
    });
    if (!response.ok) {
      throw new Error('Model update failed');
    }
    stationModelInput.value = model;
    savingStationModel = false;
    applyStationModel(model);
    stationModelStatus.textContent = 'Station model saved.';
  } catch {
    stationModelStatus.textContent = 'Could not save the station model. Try again.';
  } finally {
    savingStationModel = false;
    button.disabled = false;
  }
});

const stationLocationForm = requiredElement<HTMLFormElement>('#station-location-form');
const stationLatitude = requiredElement<HTMLInputElement>('#station-latitude');
const stationLongitude = requiredElement<HTMLInputElement>('#station-longitude');
const stationLocationStatus = requiredElement<HTMLElement>('#station-location-status');
let currentLatitude = '';
let currentLongitude = '';
let savingLocation = false;

/** Preserve unfinished coordinate edits while shared settings refresh in the background. */
function applyStationLocation(location: StationLocation | null) {
  if (!savingLocation && stationLatitude.value === currentLatitude && stationLongitude.value === currentLongitude) {
    stationLatitude.value = location ? String(location.latitude) : '';
    stationLongitude.value = location ? String(location.longitude) : '';
  }
  currentLatitude = location ? String(location.latitude) : '';
  currentLongitude = location ? String(location.longitude) : '';
}

stationLocationForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (savingLocation || !stationLocationForm.reportValidity()) {
    return;
  }
  // Empty fields clear the location; zero is a valid coordinate and must remain numeric.
  const latitude = stationLatitude.value === '' ? null : Number(stationLatitude.value);
  const longitude = stationLongitude.value === '' ? null : Number(stationLongitude.value);
  if ((latitude === null) !== (longitude === null)) {
    stationLocationStatus.textContent = 'Enter both latitude and longitude, or leave both blank.';
    return;
  }
  const button = requiredElement<HTMLButtonElement>('button[type=submit]', stationLocationForm);
  savingLocation = true;
  button.disabled = true;
  try {
    const response = await fetch('/api/settings/location', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ latitude, longitude })
    });
    if (!response.ok) {
      throw new Error('Location update failed');
    }
    currentLatitude = stationLatitude.value;
    currentLongitude = stationLongitude.value;
    stationLocationStatus.textContent = latitude === null ? 'Station location cleared.' : 'Station location saved.';
    await refresh();
  } catch {
    stationLocationStatus.textContent = 'Could not save the station location. Try again.';
  } finally {
    savingLocation = false;
    button.disabled = false;
  }
});

const browserLocationButton = requiredElement<HTMLButtonElement>('#use-browser-location');
browserLocationButton.addEventListener('click', () => {
  if (browserLocationButton.disabled) {
    return;
  }
  if (!window.isSecureContext || !navigator.geolocation) {
    stationLocationStatus.textContent = 'Browser location requires HTTPS or localhost and location services. Enter coordinates manually.';
    return;
  }
  browserLocationButton.disabled = true;
  stationLocationStatus.textContent = 'Getting this device’s location…';
  try {
    navigator.geolocation.getCurrentPosition(position => {
      // Device coordinates fill a draft; the user still chooses whether to save them for the station.
      stationLatitude.value = String(position.coords.latitude);
      stationLongitude.value = String(position.coords.longitude);
      stationLocationStatus.textContent = 'Coordinates filled. Verify this is the station location, then choose Save location.';
      browserLocationButton.disabled = false;
    }, error => {
      const messages: Record<number, string> = {
        1: 'Location permission denied. Allow location access in your browser or enter coordinates manually.',
        2: 'Location is unavailable. Check device location services or enter coordinates manually.',
        3: 'Location request timed out. Try again or enter coordinates manually.'
      };
      stationLocationStatus.textContent = messages[error.code] ?? 'Could not get location. Enter coordinates manually.';
      browserLocationButton.disabled = false;
    }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
  } catch {
    stationLocationStatus.textContent = 'Could not access location services. Enter coordinates manually.';
    browserLocationButton.disabled = false;
  }
});

// Bootstrap owns the popover presentation; the current phase label remains supplied by the dashboard.
const moonTooltipElement = requiredElement<HTMLElement>('#moon-phase');
new bootstrap.Tooltip(moonTooltipElement, { title: () => moonTooltipElement.getAttribute('aria-label')! });
