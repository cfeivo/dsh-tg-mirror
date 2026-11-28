# Publish checklist

This package is clean of personal data: no IP addresses, account ids, tokens,
home directories or machine-specific paths are bundled. `npm test` enforces
that with a privacy scan.

Before submitting to a plugin market:

1. Run `npm test` and `npm pack --dry-run`.
2. If the market index requires `repository` / `homepage`, add **your own**
   public repository URL to `package.json`; do not use a private or personal
   address you do not want published.
3. In the market `index.json`, register the full package name, version,
   `engines.node`, and a reproducible source URL with a fixed commit or
   tarball checksum.
4. Keep the plugin id `telegram-bot` in `cordis.patch.yml`; changing it would
   orphan existing profile config.

Never add tokens, chat ids, user ids, DSH home paths or generated state files
to the package.
