# Security

## Is my copy genuine?

Official versions of Kantahan are published only by the owner, at **https://github.com/P1-ng/kantahan/releases**. (`P1-ng/kantahan-updates` carries the same files for older phone apps and will be retired.) Anything from another account, site or chat group is not from this project.

**Checksums.** Each release has a `SHA256SUMS.txt`. Compare it with your download:

```powershell
Get-FileHash .\Kantahan-Setup.exe
```
```bash
sha256sum -c SHA256SUMS.txt --ignore-missing
```

**Android signature.** Every official APK is signed with one private key that isn't on GitHub. Android refuses to update Kantahan with an app signed by anyone else, and the app checks each download's checksum first. The certificate's SHA-256 is:

```
6fb60c17cc14e4671ac25103e136799bd0f01ac226f06fe007a7d062d3aaa573
```

## Who can change what

- Only the owner can push code, create version tags or publish releases. Repository rules enforce this.
- Anyone may suggest a change with a pull request. Nothing from a pull request reaches users unless the owner reviews it, merges it, and builds a release.
- Releases are built on the owner's computer. No automated build runs contributed code.

## Reporting a problem

Please report security problems privately with **[Report a vulnerability](https://github.com/P1-ng/kantahan/security/advisories/new)**, not in a public issue.

Kantahan is meant for a home network and has no login. Anyone on the same network can control it, so don't expose its port to the internet.
