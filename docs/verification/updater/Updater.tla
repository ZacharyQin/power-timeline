------------------------------- MODULE Updater -------------------------------
EXTENDS TLC
CONSTANTS PollutePluginsDir, SnapshotBeforeDrop, DropHandoffOnFirstLoad
VARIABLES op, guard, snapshotBusy, pluginsClean, reloadPhase, handoffArmed, screen
vars == <<op, guard, snapshotBusy, pluginsClean, reloadPhase, handoffArmed, screen>>

Init == /\ op = "idle"
        /\ guard = "free"
        /\ snapshotBusy = FALSE
        /\ pluginsClean = TRUE
        /\ reloadPhase = "none"
        /\ handoffArmed = FALSE
        /\ screen = "fullpage"

\* Check or install acquires the single in-flight operation guard.
StartCheck ==
    /\ op = "idle" /\ guard = "free" /\ reloadPhase = "none"
    /\ op' = "checking" /\ guard' = "held"
    /\ UNCHANGED <<snapshotBusy, pluginsClean, reloadPhase, handoffArmed, screen>>

\* Correct implementation drops OpGuard BEFORE building the returned status snapshot.
FinishCheck ==
    /\ op = "checking" /\ guard = "held"
    /\ op' = "idle"
    /\ guard' = "free"
    /\ snapshotBusy' = SnapshotBeforeDrop
    /\ UNCHANGED <<pluginsClean, reloadPhase, handoffArmed, screen>>

\* Prepare verified ZIP inside runtime_dir (never creating sibling dirs under homebrew/plugins/).
StartPrepare ==
    /\ op = "idle" /\ guard = "free" /\ reloadPhase = "none"
    /\ op' = "staging" /\ guard' = "held"
    /\ pluginsClean' = IF PollutePluginsDir THEN FALSE ELSE pluginsClean
    /\ UNCHANGED <<snapshotBusy, reloadPhase, handoffArmed, screen>>

\* Release guard before snapshot and hand verified ZIP over loopback to Decky native installer.
HandoffToDecky ==
    /\ op = "staging" /\ guard = "held"
    /\ op' = "idle"
    /\ guard' = "free"
    /\ snapshotBusy' = SnapshotBeforeDrop
    /\ reloadPhase' = "dismounting"
    /\ handoffArmed' = (screen = "fullpage")
    /\ UNCHANGED <<pluginsClean, screen>>

\* First Decky reload mounts the new plugin; handoff stays preserved across inotify double-reload.
FirstLoad ==
    /\ reloadPhase = "dismounting"
    /\ reloadPhase' = "load1"
    /\ handoffArmed' = IF DropHandoffOnFirstLoad THEN FALSE ELSE handoffArmed
    /\ UNCHANGED <<op, guard, snapshotBusy, pluginsClean, screen>>

\* Decky inotify triggers a rapid second unload/load before settle completes.
InotifySecondReload ==
    /\ reloadPhase = "load1"
    /\ reloadPhase' = "load2"
    /\ screen' = IF handoffArmed THEN "fullpage" ELSE "blackout"
    /\ UNCHANGED <<op, guard, snapshotBusy, pluginsClean, handoffArmed>>

\* After settle window, in-place replace updates the full page without blackout.
CompleteHotSwap ==
    /\ reloadPhase \in {"load1", "load2"} /\ handoffArmed
    /\ reloadPhase' = "done"
    /\ handoffArmed' = FALSE
    /\ screen' = "fullpage_new"
    /\ UNCHANGED <<op, guard, snapshotBusy, pluginsClean>>

\* Genuine uninstall (no plugin reloads before TTL) exits cleanly to Steam Library Home.
GenuineUninstallTimeout ==
    /\ reloadPhase = "dismounting" /\ handoffArmed
    /\ reloadPhase' = "uninstalled"
    /\ handoffArmed' = FALSE
    /\ screen' = "library_home"
    /\ UNCHANGED <<op, guard, snapshotBusy, pluginsClean>>

Idle == UNCHANGED vars

Next == StartCheck \/ FinishCheck \/ StartPrepare \/ HandoffToDecky
        \/ FirstLoad \/ InotifySecondReload \/ CompleteHotSwap
        \/ GenuineUninstallTimeout \/ Idle

\* Staging/backup directories must never be created inside homebrew/plugins/.
NeverPollutePluginsDir == pluginsClean
\* Once an updater operation finishes and frees its guard, its returned snapshot must not report busy.
GuardReleasedBeforeSnapshot == (op = "idle" /\ guard = "free") => ~snapshotBusy
\* Hot-reload (including Decky inotify double-reload) must never strand the full page in blackout.
NoBlackoutAfterReload == screen # "blackout"
=============================================================================
