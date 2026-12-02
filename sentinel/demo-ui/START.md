# Start the Sentinel demonstration on Windows

The page is local only. It listens on `127.0.0.1` and is not a public site. Do not merge the pull request.

Use PowerShell. Replace `C:\src\bentake2` with the folder where this repository is cloned.

## 1. Use the existing branch, without merging

```powershell
cd C:\src\bentake2
git fetch origin cursor/sentinel-v0-1-968b
git checkout cursor/sentinel-v0-1-968b
```

`git checkout` selects the branch. It does not merge it into `main`.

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
```

`npm install` installs TypeScript 5.6.3, the only development dependency. `--ignore-scripts` skips package lifecycle scripts. `npm run build` compiles the engine. The command-line playbook remains `node dist/cli.js`.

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

Choose an agency candidate, then click **New Workspace**. The server assigns a workspace id and opens preliminary coordination. Activation stays pending. The candidate is not an identity confirmation. Click **Workspace directory**, create another workspace for the same candidate, and confirm the two ids differ.

The scenario list is separate. Choose a scenario, then click **Run Sentinel Playbook**. That saves a demonstration fixture under a new workspace id. The fixture id is not the workspace id. Click **Open** on a row to recompute it. **Workspace directory** returns to the list. None of these buttons creates a live approval.

Stop the server with `Ctrl+C` and start `npm run demo` again. The directory still lists each saved workspace. Open one, return to the directory, and open another. Each file keeps its own result. The files under `sentinel\workspaces` are not a production ledger or an archive.

The three restoration scenarios are:

- Example County — fully supported operational restoration
- Example County — partial operational restoration
- Example County — unsuccessful operational restoration

The page labels the result in ordinary language. Raw engine values stay under Technical details.

## 6. Stop the server

In the PowerShell window where `npm run demo` is running, press `Ctrl+C`.
