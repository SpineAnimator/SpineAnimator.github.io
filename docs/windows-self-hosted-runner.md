# Persistent Windows runner for PSD conversion

This repository cannot host a permanent Windows machine. GitHub-hosted `windows-latest` runners are temporary. This bootstrap registers an existing, always-on Windows PC/VM as a GitHub self-hosted runner.

## Install on the Windows host

1. Use a dedicated Windows machine/VM that can remain powered on and connected to the internet.
2. Sign in to Windows with an account allowed to install services.
3. Open **Windows PowerShell as Administrator**.
4. Run the installer script from this repository:
   ```powershell
   Set-ExecutionPolicy -Scope Process Bypass
   .\scripts\install-github-windows-runner.ps1
   ```
5. When prompted, create a short-lived registration token at:
   https://github.com/SpineAnimator/SpineAnimator.github.io/settings/actions/runners/new
   Paste it into the secure prompt. Never commit or share this token.
6. Confirm the runner shows **Online** at:
   https://github.com/SpineAnimator/SpineAnimator.github.io/settings/actions/runners

The service starts automatically with Windows. Keep the host powered on. A self-hosted runner is not a cloud VM and GitHub does not supply its Windows host.

## PSD conversion

The existing PSD conversion workflow remains on GitHub-hosted Ubuntu and uses the Cloud Photoshop API. This runner bootstrap does not change that workflow, enable Adobe credentials, or expose PSD files. The Windows runner is infrastructure only until a Windows-specific conversion job is added and validated.

## Security

- Use a dedicated Windows account and restrict local administrator access.
- Do not place Adobe secrets or runner registration tokens in the repository.
- Keep the runner updated; do not run untrusted pull-request code on a persistent self-hosted runner.
- To remove it, use `C:\actions-runner\config.cmd remove` with a fresh removal token from GitHub, then uninstall the service.
