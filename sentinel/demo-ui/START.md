# Start the Sentinel v0.2 demonstration on Windows

The page is local only. It listens on `127.0.0.1` and is not a public site. Do not merge pull requests #2, #3, or #4.

Use PowerShell. Replace `C:\src\bentake2` with the folder where this repository is cloned.

## 1. Check out the P3 branch, without merging

```powershell
cd C:\src\bentake2
git fetch origin cursor/sentinel-v0-2-p3-968b
git checkout cursor/sentinel-v0-2-p3-968b
```

`git checkout` selects the program. It does not merge the branch into `main`, and it does not restore an older workspace file. Workspace files live under `sentinel\workspaces`, which Git does not track.

## 2. Use Node.js v22.21.0

```powershell
node -v
```

The command must print `v22.21.0`. The playbook and the demonstration server both refuse any other version.

If another version is installed, install 22.21.0 and open a new PowerShell window before continuing. With nvm-windows:

```powershell
nvm install 22.21.0
nvm use 22.21.0
node -v
```

## 3. Install the approved development dependency and compile

From the `sentinel` folder:

```powershell
cd C:\src\bentake2\sentinel
npm install --ignore-scripts
npm run build
npm test
```

`npm install` installs TypeScript 5.6.3, the only development dependency. `--ignore-scripts` skips package lifecycle scripts. `npm run build` compiles the engine and the source adapters. `npm test` runs the existing playbook tests, the P2 lifecycle tests, and the P3 adapter tests.

## 4. Start the demonstration interface

```powershell
npm run demo
```

Leave that window open. It prints:

```text
listening http://127.0.0.1:4710/
```

## 5. Open the page

In a browser on the same computer, open:

```text
http://127.0.0.1:4710/
```

Start with **New Workspace**, not a completed scenario.

1. Choose the fictional agency candidate and click **New Workspace**. The server assigns the workspace id. Activation is pending. The candidate is not an identity confirmation.
2. Choose a fictional source dataset for that same candidate and click **Use fictional source dataset**. This retrieves the conversation and the identity lookup. It does not retrieve Salesforce cases or Jira issues, and it does not confirm identity.
3. Read the Slack, Salesforce, and Jira panels. Before identity confirmation, Salesforce and Jira say retrieval has not occurred. That is different from zero records.
4. Submit **manual activation**. The urgent handoff is generated from the conversation. It is not accepted, and it does not open Salesforce or Jira.
5. To record a refusal, change the identity target to a value that is not the candidate and submit it. The engine refuses it. The refusal stays in Decision history. Cases and Jira stay unretrieved.
6. Submit the candidate id. Identity confirmation is a separate act. After the engine applies it, Salesforce cases and Jira issues are retrieved for that fictional agency only.
7. Read the qualification draft. Then submit formal escalation approval as the fictional manager.
8. Submit the stakeholder, support, and ownership acceptances the page offers. The fictional role menu is not organizational authority.
9. Stop the server with `Ctrl+C`, run `npm run demo` again, and click **Open** on the same workspace. The decision history and the earlier source snapshots are still there.
10. A closure attempt before the reviews, or on the blocked dataset, stays refused. Use a second new workspace with the supported dataset for a closure the engine can apply, then submit standing determination as its own act.

The scenario list remains a read-only demonstration. **Run Sentinel Playbook** does not accept new acts.

## 6. Stop the server

In the PowerShell window where `npm run demo` is running, press `Ctrl+C`.

## Workspace rollback

Switching Git branches does not roll a workspace back to an older schema.

- A workspace that began as P1 (`sentinel.workspace.v0.2.p1`) keeps a one-time copy at `workspace.p1.json` beside `workspace.json`. That copy is the file as it was before the first later write. To read it with the P1 program, stop the server and copy `workspace.p1.json` over `workspace.json` for that workspace only. Do not delete `workspace.json` until that copy is in place. Later files that contain `decision_recorded` events, or a `retrievals` field, are not readable by the P1 parser.
- A workspace that began as P2 (`sentinel.workspace.v0.2.p2`) keeps a one-time copy at `workspace.p2.json` before the first P3 write. The P2 program accepts only the P2 schema. Copy `workspace.p2.json` over `workspace.json` to return that workspace to the P2 program. The P3 program can still read the P2 file, and the first P3 write creates the copy if it is missing.
- A workspace created by P3 has no `workspace.p1.json` and no `workspace.p2.json`. `workspace.json.bak` is the previous P3 revision and still contains the decision history. Replacing the live file with the `.bak` copy restores that revision. It does not delete history from the copy you keep.
- Do not hand-edit the journal to remove a refusal. A refused act stays a historical record.
