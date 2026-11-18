--------------------------------- MODULE Fan ---------------------------------
EXTENDS TLC
CONSTANTS SkipJournal, IgnoreConflict, ReverseRestore, SkipTakeoverRecheck, AllowTakeoverRace
VARIABLES stage, os, target, initial, journal, stopped, seenClear, external, violations
vars == <<stage, os, target, initial, journal, stopped, seenClear, external, violations>>
Init == /\ stage = "prepared" /\ initial \in {"os", "ec"}
        /\ os = IF initial = "os" THEN "original" ELSE "off"
        /\ target = "auto" /\ journal = FALSE /\ stopped = FALSE
        /\ seenClear = FALSE /\ external = FALSE /\ violations = {}
Prepare == /\ stage = "prepared" /\ stage' = "stopping" /\ journal' = ~SkipJournal
           /\ UNCHANGED <<os, target, initial, stopped, seenClear, external, violations>>
StopService == /\ stage = "stopping" /\ ~external /\ os \in {"off", "original"}
               /\ os' = "off" /\ stage' = "inspect"
               /\ UNCHANGED <<target, initial, journal, stopped, seenClear, external, violations>>
VerifyStopped == /\ stage = "inspect" /\ os = "off" /\ target = "auto" /\ ~external
                 /\ seenClear' = TRUE /\ stage' = "writing"
                 /\ UNCHANGED <<os, target, initial, journal, stopped, external, violations>>
RecheckTarget == /\ stage = "writing" /\ ~stopped
                 /\ stage' = IF target = "auto" \/ SkipTakeoverRecheck THEN "checked" ELSE "conflict"
                 /\ UNCHANGED <<os, target, initial, journal, stopped, seenClear, external, violations>>
WriteMax == /\ stage = "checked" /\ seenClear /\ ~stopped
            /\ stage' = "written" /\ target' = "maximum"
            /\ violations' = violations \cup (IF journal THEN {} ELSE {"journal"})
                                        \cup (IF external THEN {"takeover"} ELSE {})
            /\ UNCHANGED <<os, initial, journal, stopped, seenClear, external>>
Ready == /\ stage = "written" /\ ~stopped /\ stage' = "maximum"
         /\ UNCHANGED <<os, target, initial, journal, stopped, seenClear, external, violations>>
ExternalOwner == /\ ~external /\ ((stage \in {"writing", "written", "maximum"})
                                    \/ (AllowTakeoverRace /\ stage = "checked"))
                 /\ external' = TRUE /\ target' = "manual"
                 /\ UNCHANGED <<stage, os, initial, journal, stopped, seenClear, violations>>
Stop == /\ ~stopped /\ stage \in {"stopping", "inspect", "writing", "checked", "written", "maximum"}
        /\ stopped' = TRUE
        /\ UNCHANGED <<stage, os, target, initial, journal, seenClear, external, violations>>
ObserveConflict == /\ external /\ stage = "maximum" /\ stage' = "conflict"
                   /\ UNCHANGED <<os, target, initial, journal, stopped, seenClear, external, violations>>
BeginRestore == /\ stopped /\ stage \in {"stopping", "inspect", "writing", "checked", "written", "maximum"}
                /\ stage' = IF external /\ ~IgnoreConflict THEN "conflict"
                             ELSE IF ~journal \/ os = "original" THEN "released" ELSE "restoring"
                /\ UNCHANGED <<os, target, initial, journal, stopped, seenClear, external, violations>>
ResetEC == /\ stage = "restoring" /\ stage' = "automatic" /\ target' = "auto"
           /\ violations' = violations \cup (IF external THEN {"restore"} ELSE {})
           /\ UNCHANGED <<os, initial, journal, stopped, seenClear, external>>
RestoreService == /\ initial = "os"
                  /\ stage = "automatic" \/ (ReverseRestore /\ stage = "restoring")
                  /\ os' = "original" /\ stage' = "released"
                  /\ violations' = violations \cup (IF target = "auto" THEN {} ELSE {"order"})
                  /\ UNCHANGED <<target, initial, journal, stopped, seenClear, external>>
ReleaseEC == /\ stage = "automatic" /\ initial = "ec" /\ stage' = "released"
             /\ UNCHANGED <<os, target, initial, journal, stopped, seenClear, external, violations>>
Idle == UNCHANGED vars
Next == Prepare \/ StopService \/ VerifyStopped \/ RecheckTarget \/ WriteMax \/ Ready \/ ExternalOwner \/ Stop
        \/ ObserveConflict \/ BeginRestore \/ ResetEC \/ RestoreService \/ ReleaseEC \/ Idle

\* Before a maximum write, the worker must persist the prior owner and recovery stage.
JournalBeforeMaximum == "journal" \notin violations
\* Do not reset a target after observing a replacement owner during recovery.
RespectExternalOnRestore == "restore" \notin violations
\* The EC target returns to automatic before the original OS service restarts.
AutomaticBeforeOS == "order" \notin violations
\* A manual target written after inspection must not be overwritten by takeover.
PreserveNewManualTarget == "takeover" \notin violations
=============================================================================
