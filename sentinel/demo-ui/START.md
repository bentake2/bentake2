# Start the Sentinel v0.2 demonstration on Windows

The page is local only. It listens on `127.0.0.1` and is not a public site. Do not merge pull requests #2 or #3.

Use PowerShell. Replace `C:\src\bentake2` with the folder where this repository is cloned.

## 1. Check out the P2 branch, without merging

```powershell
cd C:\src\bentake2
git fetch origin cursor/sentinel-v0-2-p2-968b
git checkout cursor/sentinel-v0-2-p2-968b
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

`npm install` installs TypeScript 5.6.3, the only development dependency. `--ignore-scripts` skips package lifecycle scripts. `npm run build` compiles the engine. `npm test` runs the existing playbook tests and the P2 lifecycle tests.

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
2. Choose a fictional evidence profile for that same candidate and click **Use fictional evidence profile**. The profile does not copy prerecorded lifecycle acts and does not confirm identity.
3. Submit **manual activation**. The urgent handoff is generated from the conversation. It is not accepted, and it does not open Salesforce or Jira.
4. To record a refusal, change the identity target to a value that is not the candidate and submit it. The engine refuses it. The refusal stays in Decision history.
5. Submit the candidate id. Identity confirmation is a separate act.
6. Read the qualification draft. Then submit formal escalation approval as the fictional manager.
7. Submit the stakeholder, support, and ownership acceptances the page offers. The fictional role menu is not organizational authority.
8. Stop the server with `Ctrl+C`, run `npm run demo` again, and click **Open** on the same workspace. The decision history is still there.
9. A closure attempt before the reviews, or on the blocked profile, stays refused. Use a second new workspace with the supported profile for a closure the engine can apply, then submit standing determination as its own act.

The scenario list remains a read-only demonstration. **Run Sentinel Playbook** does not accept new acts.

## 6. Stop the server

In the PowerShell window where `npm run demo` is running, press `Ctrl+C`.

## Workspace rollback

Switching Git branches does not roll a workspace back to an older schema.

- A workspace that began as P1 (`sentinel.workspace.v0.2.p1`) keeps a one-time copy at `workspace.p1.json` beside `workspace.json`. That copy is the file as it was before the first P2 write. To read it with the P1 program, stop the server and copy `workspace.p1.json` over `workspace.json` for that workspace only. Do not delete `workspace.json` until that copy is in place. P2 files that contain `decision_recorded` events are not readable by the P1 parser.
- A workspace created by P2 has no `workspace.p1.json`. `workspace.json.bak` is the previous P2 revision and still contains the decision history. Replacing the live file with the `.bak` copy restores that revision. It does not delete history from the copy you keep.
- Do not hand-edit the journal to remove a refusal. A refused act stays a historical record.
