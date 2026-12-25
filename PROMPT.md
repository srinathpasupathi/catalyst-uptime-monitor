# Setup prompt

Open this folder in Claude Code, Codex or Cursor on a machine with Node 24 and the Catalyst CLI, and paste this:

```text
Set up this uptime monitor in my own Catalyst by Zoho project. Read README.md and AGENTS.md first.

1. Check that Node is version 22 or later, that the Catalyst CLI is installed and that I am logged in. If not, tell me what to run.
2. Show me my Catalyst projects and ask which one to use. Do not pick one yourself.
3. Run catalyst init for that project. Keep the existing catalyst.json.
4. Create the four tables exactly as in README.md. If you cannot create tables, give me the steps for the console and wait. Check with me that open_key and lock_name are unique columns.
5. Ask me which sites to watch, and remind me that the names will be public. Add them to UptimeSites, or give me the rows to add.
6. Ask me for the sender and the addresses for alerts. The sender must be verified under Mail in the console.
7. Copy functions/check_sites/catalyst-config.example.json to catalyst-config.json in the same folder and fill in the addresses. Do not commit it.
8. Run npm run setup and npm test. Stop if a test fails.
9. Tell me what will be deployed and where, and ask me before you run: catalyst deploy --only functions:check_sites,functions:uptime_status
10. Guide me through the job pool and the 5 minute cron in the console, as in README.md.
11. After the first run, open the status page and check that every site has a recent check. If the job failed, read its log with me.
```
