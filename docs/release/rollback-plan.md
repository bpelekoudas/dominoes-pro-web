# Rollback plan

This is for the live service `uhoh-dominoes` (`srv-db9vq8e1egvs738qn1jg`), which auto-deploys the branch `cursor/multiplayer-rebuild-238c`. The disk is `uhoh-sqlite` (`dsk-db9vq8m1egvs738qn1rg`), 1 GB, mounted at `/var/data`.

Never force-push that branch. Never reset it. A rollback or a revert does not need either.

Player data is not in git. Rolling the code back leaves the database where it is. Restore the database only when a release damaged it.

## Pre-release checklist

Do this before the deploy that testers will see.

1. Confirm the commit you are about to ship, and that the service is still tracking `cursor/multiplayer-rebuild-238c` with auto-deploy on. The dashboard is [uhoh-dominoes](https://dashboard.render.com/web/srv-db9vq8e1egvs738qn1jg).
2. `npm test` passed on that commit.
3. Write down the commit that is live right now. The Deploys page shows it. The same 7 characters are on the table header and at the bottom of the sign-in sheet. That commit is the last good one if this release goes wrong.
4. Disk snapshot. Open the service's **Disk** page and note the newest snapshot of `uhoh-sqlite` and when Render took it. Render creates one about every 24 hours and keeps them for 7 days. The dashboard and the API can list and restore those snapshots. They cannot start a new one. ([Render's disk docs](https://render.com/docs/disks), [list snapshots](https://api-docs.render.com/reference/list-snapshots), [restore snapshot](https://api-docs.render.com/reference/restore-snapshot). A 2023 request for a manual snapshot is still open.)
5. Because that snapshot may be hours old, and because Render says a disk snapshot is the wrong tool for recovering a custom database, also take the app's own copy. Open the service in the dashboard and use the **Shell** tab. List the copies:

   ```bash
   node scripts/restore-db.mjs --data /var/data
   ```

   The newest file is the consistent SQLite snapshot. Copy it off the machine before you deploy. On this Node service, Magic-Wormhole is already installed:

   ```bash
   wormhole send /var/data/backups/uhoh-YYYY-MM-DDTHH-MM-SS.sqlite
   ```

   Use the filename the list printed. From another computer, `wormhole receive` and type the code. `scp -s` to `srv-db9vq8e1egvs738qn1jg@ssh.oregon.render.com` works too, after SSH is set up.
6. Deploy. A disk-backed service stops the old copy for a few seconds before the new one starts. Phones show that they are reconnecting and sit back down.

## Find the last good commit

- On the service's **Deploys** page, each successful deploy shows its commit. The last one that was healthy is the last good commit.
- On the site, the 7-character stamp on the table header, and the same stamp at the bottom of the sign-in sheet, is that commit's short SHA. The home screen does not show it. The web build runs `git rev-parse --short=7 HEAD` and stamps the page and the service worker with it. If the stamp says `dev0000`, that build could not read git.
- The service worker cache name is `uhoh-shell-` plus those same 7 characters. Fetch the worker and read the line:

  ```bash
  curl -sS https://uhohdominoes.com/sw.js | grep uhoh-shell-
  ```

  A good deploy of commit `8306a1c…` would show `uhoh-shell-8306a1c`. Use the short SHA of the commit you are checking, not this example.
- Render sets `RENDER_GIT_COMMIT` to the full SHA of the deploy. Bug reports store that value. The first 7 characters should match the stamp.

`www.uhohdominoes.com` and `uhoh-dominoes.onrender.com` redirect page loads to `https://uhohdominoes.com`. `/health` and `/sw.js` answer on the Render hostname without that redirect.

## Roll the code back

Use one of these. The dashboard path is faster. The git path is what keeps the branch itself off the bad commit. Do the git revert as well whenever you used the dashboard, before you turn auto-deploy back on. Otherwise the next push builds the bad tip again.

### Render: roll back to a previous deploy

This reuses that deploy's build. It does not change git, and it does not roll back the disk.

1. Open the service's **Deploys** page.
2. On the last good successful deploy, click **Rollback**.
3. On the confirmation page, click **Rollback to this deploy**.

A dashboard rollback turns **automatic deploys off**, so a later push does not go out by itself. The API rollback does not turn them off. Turn automatic deploys back on from the service's **Settings** page only after the branch tip is a commit you want live. Environment variables for the rollback come from the deploy you picked. The disk keeps whatever is on it now.

You can only roll back to a deploy whose build Render still has stored.

### Git: revert on the live branch

This is a normal push. It is not a force-push and not a reset.

```bash
git fetch origin cursor/multiplayer-rebuild-238c
git checkout cursor/multiplayer-rebuild-238c
git revert --no-edit <bad-commit>
git push origin cursor/multiplayer-rebuild-238c
```

Revert each bad commit, newest first. For a merge commit, use `git revert -m 1 <merge-commit>`. Auto-deploy is on for this branch, so the push builds and deploys the revert, unless a dashboard rollback already turned auto-deploy off. In that case the push only updates GitHub until you turn auto-deploy back on.

## Check that the rollback worked

The good commit's short SHA below is the 7 characters from the deploy you rolled back to.

```bash
curl -sS -D - https://uhohdominoes.com/health -o /tmp/uhoh-health.json
curl -sS -D - https://uhohdominoes.com/admin -o /dev/null
curl -sS https://uhohdominoes.com/sw.js | grep uhoh-shell-
```

- `/health` returns **200** and `{"ok":true}` while the process is taking games. It returns **503** and `{"ok":false}` while a deploy is draining. Wait out a 503 and try again.
- `/admin` with no sign-in cookie returns **401**. A signed-in account that is not on the allowlist gets 403 instead. The check after a rollback is the signed-out 401.
- `sw.js` contains `uhoh-shell-` plus the 7-character stamp of the commit you meant to restore.

Open the site on a phone. The same 7 characters show in the header. Create a room or sit back down. The game file is still the one on the disk.

## Restore player data

The live database is SQLite at `/var/data/uhoh.sqlite` (`DATA_DIR=/var/data` in `render.yaml`; the filename is `uhoh.sqlite` unless `DB_FILE` is set). A deploy does not delete that disk.

The server writes a consistent snapshot with SQLite's own backup:

- about 30 seconds after the process starts
- every 6 hours (`BACKUP_EVERY_MS`, default `21600000`)
- again on shutdown (`SIGTERM` from Render, or `SIGINT`)

Files land in `/var/data/backups`, named `uhoh-<timestamp>.sqlite`, where the timestamp is the UTC time with `:` and `.` turned into `-`. The 8 newest are kept, and fewer if they would pass 400 MB. `BACKUP_MIRROR_DIR` is unset on this one-disk service, so nothing copies them anywhere else. They survive a bad write and a deploy. They do not survive a deleted disk.

List them (this does not change anything):

```bash
node scripts/restore-db.mjs --data /var/data
```

The script's flags are only `--data`, `--file`, and `--yes`.

### Put a snapshot back

The server has to be stopped first. A running process keeps the old database open, and the script will not replace the file without `--yes`.

On Render the disk is mounted only while this one instance is running, and a one-off job cannot see it. Suspending the service stops Node and also closes the Shell. Use a start command that leaves the instance up with Node stopped:

1. In **Settings**, copy the start command. It is `npm start`.
2. Change the start command to `sleep infinity` and save. Render stops the old process, then starts an instance that is not opening the database. The disk stays mounted.
3. Open the Shell and restore. The build already produced `packages/server/dist/backup.js`, which this script loads.

   ```bash
   node scripts/restore-db.mjs --data /var/data --file /var/data/backups/uhoh-YYYY-MM-DDTHH-MM-SS.sqlite --yes
   ```

   It prints the live path and the previous file, `/var/data/uhoh.sqlite.before-restore`. It also removes `uhoh.sqlite-wal` and `uhoh.sqlite-shm` so the restarted server cannot replay the old writes.
4. Set the start command back to `npm start` and save. That deploy starts the game on the restored file.
5. Run the checks above: `/health` is 200, `/admin` is 401, and the service-worker name matches the commit that is now live.

If the Shell says the backup module is missing, the instance you are on was not built. Put the start command back to `npm start`, let a normal deploy finish, and use a snapshot that is still in `/var/data/backups` after that.

### When the app snapshots are not enough

Restoring a Render disk snapshot replaces the **entire** disk and throws away everything written after that snapshot. Render's docs say not to use that for a custom database, because a filesystem snapshot can come back inconsistent. Prefer `scripts/restore-db.mjs`.

Use the Disk page restore only when the backups folder itself is gone or unreadable. Pick the snapshot you wrote down before the release. The service restarts as part of that restore. Then run the same `/health`, `/admin`, and `uhoh-shell-` checks.
