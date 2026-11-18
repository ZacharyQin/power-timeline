------------------------------- MODULE Storage -------------------------------
EXTENDS Naturals, TLC
CONSTANTS MaxId, UnsafeDelete, ReplayOnRead, LoseFence, SkipRestore, AllowOldTerminal
VARIABLES tracked, nextId, receipts, work, effects, view, terminal, readId, charge, violation, didDelete
vars == <<tracked, nextId, receipts, work, effects, view, terminal, readId, charge, violation, didDelete>>
Ids == 1..MaxId
Init == /\ tracked = 0 /\ nextId = 1 /\ receipts = [i \in Ids |-> "none"]
        /\ work = 0 /\ effects = [i \in Ids |-> 0]
        /\ view = "idle" /\ terminal = {} /\ readId = 0
        /\ charge = "owned" /\ violation = {} /\ didDelete = FALSE

Track == /\ tracked = 0 /\ nextId \in Ids
         /\ tracked' = nextId /\ nextId' = nextId + 1 /\ view' = "tracking"
         /\ UNCHANGED <<receipts, work, effects, terminal, readId, charge, violation, didDelete>>
Begin == /\ work = 0 /\ tracked # 0 /\ receipts[tracked] = "none"
         /\ receipts' = [receipts EXCEPT ![tracked] = IF UnsafeDelete THEN "none" ELSE "pending"]
         /\ work' = tracked /\ didDelete' = FALSE
         /\ UNCHANGED <<tracked, nextId, effects, view, terminal, readId, charge, violation>>
ReleaseCharge == /\ work # 0 /\ charge = "owned" /\ charge' = "released"
                 /\ UNCHANGED <<tracked, nextId, receipts, work, effects, view, terminal, readId, violation, didDelete>>
Delete == /\ work # 0 /\ ~didDelete /\ effects[work] < 2
          /\ charge = "released" \/ SkipRestore
          /\ effects' = [effects EXCEPT ![work] = @ + 1] /\ didDelete' = TRUE
          /\ violation' = violation \cup (IF receipts[work] = "pending" THEN {} ELSE {"journal"})
                                    \cup (IF charge = "released" THEN {} ELSE {"charge"})
          /\ UNCHANGED <<tracked, nextId, receipts, work, view, terminal, readId, charge>>
Finish == /\ work # 0 /\ didDelete
          /\ receipts' = [receipts EXCEPT ![work] = "finished"] /\ work' = 0 /\ didDelete' = FALSE
          /\ UNCHANGED <<tracked, nextId, effects, view, terminal, readId, charge, violation>>
Restart == /\ work # 0
           /\ receipts' = [receipts EXCEPT ![work] = IF @ = "pending" THEN "finished" ELSE @]
           /\ work' = 0 /\ didDelete' = FALSE
           /\ UNCHANGED <<tracked, nextId, effects, view, terminal, readId, charge, violation>>
ReadStatus == /\ tracked # 0 /\ readId = 0 /\ receipts[tracked] = "none" /\ readId' = tracked
              /\ UNCHANGED <<tracked, nextId, receipts, work, effects, view, terminal, charge, violation, didDelete>>
LateNull == /\ readId # 0 /\ readId' = 0
            /\ view' = IF tracked = readId \/ LoseFence THEN "unknown" ELSE view
            /\ violation' = IF tracked # readId /\ LoseFence THEN violation \cup {"stale"} ELSE violation
            /\ UNCHANGED <<tracked, nextId, receipts, work, effects, terminal, charge, didDelete>>
ReceiveTerminal == \E id \in Ids:
    /\ receipts[id] = "finished" /\ id \notin terminal
    /\ terminal' = terminal \cup {id}
    /\ tracked' = IF tracked = id THEN 0 ELSE tracked
    /\ view' = IF tracked = id \/ AllowOldTerminal THEN "terminal" ELSE view
    /\ violation' = IF AllowOldTerminal /\ id < nextId - 1 THEN violation \cup {"oldTerminal"} ELSE violation
    /\ UNCHANGED <<nextId, receipts, work, effects, readId, charge, didDelete>>
LateTerminal == \E id \in Ids:
    /\ AllowOldTerminal /\ id \in terminal /\ id < nextId - 1
    /\ view' = "terminal" /\ violation' = violation \cup {"oldTerminal"}
    /\ UNCHANGED <<tracked, nextId, receipts, work, effects, terminal, readId, charge, didDelete>>
Replay == /\ ReplayOnRead /\ readId # 0 /\ work = 0 /\ effects[readId] = 1
          /\ work' = readId /\ receipts' = [receipts EXCEPT ![readId] = "pending"] /\ readId' = 0
          /\ UNCHANGED <<tracked, nextId, effects, view, terminal, charge, violation, didDelete>>
Abandon == /\ tracked # 0 /\ view = "unknown"
           /\ tracked' = 0 /\ view' = "idle"
           /\ UNCHANGED <<nextId, receipts, work, effects, terminal, readId, charge, violation, didDelete>>
Idle == UNCHANGED vars
Next == Track \/ Begin \/ ReleaseCharge \/ Delete \/ Finish \/ Restart \/ ReadStatus \/ LateNull
        \/ ReceiveTerminal \/ LateTerminal \/ Replay \/ Abandon \/ Idle

\* Destructive work follows a successful durable receipt write.
JournalBeforeDelete == "journal" \notin violation
\* Settings are not removed while plugin charge recovery is active.
RestoreBeforeDelete == "charge" \notin violation
\* Reconciliation does not execute the same request again.
AtMostOnce == \A i \in Ids: effects[i] <= 1
\* An old asynchronous status callback cannot change the current view.
StatusFence == "stale" \notin violation
\* An old submit completion cannot replace the view of a newer clear.
TerminalFence == "oldTerminal" \notin violation
=============================================================================
