# Security policy

## Supported versions

Security fixes target the current `main` branch. Older commits and custom deployments do not have a separate maintenance commitment. When reporting an issue, include the affected commit or version so maintainers can identify the code involved.

## Report a vulnerability privately

Use [GitHub private vulnerability reporting](https://github.com/MJCSStudios/StationView/security/advisories/new) to report a suspected vulnerability to the maintainers. You can also look for **Report a vulnerability** under the repository's **Security** tab.

This channel requires private vulnerability reporting to be enabled for the repository. If it is unavailable, open an issue asking for a private reporting channel without describing the vulnerability or including sensitive data.

Do not publish exploit details in public issues, pull requests, discussions, or logs while a report is being investigated. Ordinary bugs and feature requests belong in [GitHub Issues](https://github.com/MJCSStudios/StationView/issues).

Include the following in a private report:

- The affected commit or version and relevant operating system, runtime, and deployment configuration.
- A description of the issue, its likely impact, and any access or configuration needed to reproduce it.
- Minimal reproduction steps using synthetic readings and a disposable database.
- Sanitized logs or screenshots and any suggested mitigation.

Do not attach credentials, private keys, real weather databases, exact station coordinates, personal addresses, or unredacted configuration. Test only installations and data you own or have permission to assess. Avoid destructive tests or tests against live collection services.

Maintainers will review reports and coordinate investigation, remediation, and disclosure with the reporter. This volunteer project does not promise a response deadline or a bounty.

## Deployment considerations

StationView is designed for use on a trusted local network. Follow the [README](README.md) and [deployment guide](deploy/DEPLOYMENT.md) for the application's listeners, optional station IP filtering, HTTPS setup, and local configuration. Do not treat a station IP filter as user authentication or expose the application directly to the public Internet.

Keep deployment credentials and private certificate material outside the repository. Treat databases, saved coordinates, logs, and backups as potentially sensitive. Consult the [backup guide](deploy/backblaze/README.md) when configuring optional backups, and keep backup credentials and encryption passwords out of reports and contributions.
