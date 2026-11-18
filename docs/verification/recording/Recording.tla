------------------------------ MODULE Recording ------------------------------
EXTENDS Naturals, TLC
CONSTANTS MaxSamples, BridgeGap, PublishBeforeCommit
VARIABLES count, revision, epoch, last, request, stage, interval, badGap
vars == <<count, revision, epoch, last, request, stage, interval, badGap>>
Init == /\ count = 0 /\ revision = 0 /\ epoch = 1 /\ last = FALSE
        /\ request = "none" /\ stage = "idle" /\ interval = FALSE /\ badGap = FALSE
Inspect == /\ stage = "idle" /\ count < MaxSamples
           /\ request' \in (IF last THEN {"continuous", "break", "duplicate"} ELSE {"first"})
           /\ stage' = "inspected" /\ UNCHANGED <<count, revision, epoch, last, interval, badGap>>
DropDuplicate == /\ stage = "inspected" /\ request = "duplicate" /\ stage' = "idle" /\ request' = "none"
                 /\ UNCHANGED <<count, revision, epoch, last, interval, badGap>>
BeginTransaction == /\ stage = "inspected" /\ request # "duplicate"
                    /\ stage' = "writing"
                    /\ revision' = IF PublishBeforeCommit THEN revision + 1 ELSE revision
                    /\ UNCHANGED <<count, epoch, last, request, interval, badGap>>
Commit == /\ stage = "writing" /\ stage' = "committed"
          /\ count' = count + 1 /\ last' = TRUE
          /\ interval' = (request = "continuous" \/ (BridgeGap /\ request = "break"))
          /\ badGap' = (badGap \/ (request # "continuous" /\ interval'))
          /\ UNCHANGED <<epoch, revision, request>>
Rollback == /\ stage = "writing" /\ stage' = "idle" /\ request' = "none"
            /\ UNCHANGED <<count, revision, epoch, last, interval, badGap>>
Publish == /\ stage = "committed" /\ stage' = "idle" /\ request' = "none"
           /\ revision' = IF PublishBeforeCommit THEN revision ELSE revision + 1
           /\ UNCHANGED <<count, epoch, last, interval, badGap>>
Reset == /\ stage = "idle" /\ epoch = 1
         /\ epoch' = 2 /\ count' = 0 /\ revision' = 0 /\ last' = FALSE /\ interval' = FALSE
         /\ UNCHANGED <<stage, request, badGap>>
Idle == UNCHANGED vars
Next == Inspect \/ DropDuplicate \/ BeginTransaction \/ Commit \/ Rollback \/ Publish \/ Reset \/ Idle

\* Intervals cannot bridge a discontinuity in the three clocks or an initial/reset boundary.
NoEnergyAcrossGap == ~badGap
\* Publication must not advance past the committed sample in this recording epoch.
CommitBeforePublish == revision <= count
=============================================================================
