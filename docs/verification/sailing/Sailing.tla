------------------------------- MODULE Sailing -------------------------------
EXTENDS TLC
CONSTANTS SkipReady, SkipPending, IgnoreNative
VARIABLES stage, hw, pending, owner, native, checked, violations
vars == <<stage, hw, pending, owner, native, checked, violations>>
Init == /\ stage = "native" /\ hw = "upper" /\ pending = FALSE
        /\ owner = "alive" /\ native = FALSE /\ checked = "none" /\ violations = {}

Prepare == /\ stage = "native" /\ stage' = "journal" /\ UNCHANGED <<hw, pending, owner, native, checked, violations>>
GuardReady == /\ stage = "journal" /\ owner = "alive" /\ stage' = "ready"
              /\ UNCHANGED <<hw, pending, owner, native, checked, violations>>
JournalPending == /\ (stage = "ready" \/ (SkipReady /\ stage = "journal")) /\ owner = "alive"
                  /\ checked' = stage /\ stage' = "locked" /\ pending' = ~SkipPending
                  /\ UNCHANGED <<hw, owner, native, violations>>
WriteLimit == /\ stage = "locked" /\ owner = "alive" /\ stage' = "written"
              /\ hw' = "lower"
              /\ violations' = violations \cup (IF checked = "ready" THEN {} ELSE {"ready"})
                                          \cup (IF pending THEN {} ELSE {"pending"})
              /\ UNCHANGED <<pending, owner, native, checked>>
CommitOwned == /\ stage = "written" /\ owner = "alive" /\ stage' = "owned" /\ pending' = FALSE
               /\ UNCHANGED <<hw, owner, native, checked, violations>>
OwnerLost == /\ stage \in {"journal", "ready", "locked", "written", "owned"} /\ owner = "alive"
             /\ owner' = "lost" /\ UNCHANGED <<stage, hw, pending, native, checked, violations>>
NativeOverride == /\ stage = "owned" /\ owner = "alive" /\ ~native
                  /\ native' = TRUE /\ UNCHANGED <<stage, hw, pending, owner, checked, violations>>
ExternalWrite == /\ stage = "owned" /\ hw = "lower" /\ ~native
                 /\ hw' = "external" /\ UNCHANGED <<stage, pending, owner, native, checked, violations>>
Recover == /\ stage \in {"journal", "ready", "locked", "written", "owned"}
           /\ IF stage \in {"locked", "written"} THEN owner = "lost" ELSE TRUE
           /\ stage' = "released"
           /\ hw' = IF hw = "lower" /\ (stage = "owned" \/ pending) /\ (~native \/ IgnoreNative)
                    THEN "upper" ELSE hw
           /\ violations' = IF native /\ hw' # hw THEN violations \cup {"native"} ELSE violations
           /\ UNCHANGED <<pending, owner, native, checked>>
Idle == UNCHANGED vars
Next == Prepare \/ GuardReady \/ JournalPending \/ WriteLimit \/ CommitOwned \/ OwnerLost
        \/ NativeOverride \/ ExternalWrite \/ Recover \/ Idle

\* A charge-limit write needs both a ready guard and a durable pending target.
ReadyBeforeWrite == "ready" \notin violations
PendingBeforeWrite == "pending" \notin violations /\ "pending" \notin violations
\* A completed recovery preserves the Steam change, even if it equals the owned value.
NativeWins == "native" \notin violations
\* After owner death, completed recovery cannot leave an unrecognized plugin limit behind.
RecoveredOwnerLoss == (stage = "released" /\ owner = "lost" /\ ~native) => hw # "lower"
=============================================================================
