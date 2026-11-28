# Security notes

- The bot token is resolved at runtime from DSH credentials or the environment and is never stored in this package.
- Status files are written with mode `0600` in the configured data directory.
- Set `allowedUsers` to restrict who can drive the mirror. When it is empty, all senders are accepted.
- This plugin never selects or changes a model. Model choice stays with the DSH user.
- Report security issues to **cfeivo@gmail.com**. Do not include tokens, full configuration or private chat history.
