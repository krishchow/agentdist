---
"agentdist": patch
---

Kilo Code: do not add an MCP server for the user before Kilo has run once. Kilo took the new settings file for an old one and stopped asking before shell commands. The install now says to run `kilo config check` first, and an uninstall says when that permission is set.
