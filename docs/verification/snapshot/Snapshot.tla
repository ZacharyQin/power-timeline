------------------------------ MODULE Snapshot ------------------------------
EXTENDS Naturals, TLC
CONSTANTS IgnoreRetired, IgnoreRevision, IgnoreEventFence
VARIABLES epoch, revision, retired, maxima, pulled, eventAfterPull, violations
vars == <<epoch, revision, retired, maxima, pulled, eventAfterPull, violations>>
Epochs == 1..2
Revisions == 0..2
Candidates == [e : Epochs, r : Revisions]
NoPull == [e |-> 0, r |-> 0]
Init == /\ epoch = 0 /\ revision = 0 /\ retired = {}
        /\ maxima = [e \in Epochs |-> 0] /\ pulled = NoPull
        /\ eventAfterPull = FALSE /\ violations = {}

Allowed(v) == /\ v.e \notin retired \/ IgnoreRetired
              /\ v.e # epoch \/ v.r >= revision \/ IgnoreRevision
Receive(v) == /\ epoch' = v.e /\ revision' = v.r
              /\ retired' = IF epoch # 0 /\ epoch # v.e THEN retired \cup {epoch} ELSE retired
              /\ maxima' = [maxima EXCEPT ![v.e] = IF @ > v.r THEN @ ELSE v.r]

PullStart == /\ pulled = NoPull /\ pulled' \in Candidates
             /\ eventAfterPull' = FALSE
             /\ UNCHANGED <<epoch, revision, retired, maxima, violations>>
Event == \E v \in Candidates:
    /\ Allowed(v) /\ Receive(v)
    /\ eventAfterPull' = (pulled # NoPull \/ eventAfterPull)
    /\ UNCHANGED <<pulled, violations>>
PullFinish == /\ pulled # NoPull
              /\ LET passes == ~eventAfterPull \/ epoch = pulled.e IN
                   IF (passes \/ IgnoreEventFence) /\ Allowed(pulled)
                   THEN /\ Receive(pulled)
                        /\ violations' = IF passes THEN violations ELSE violations \cup {"pull"}
                   ELSE UNCHANGED <<epoch, revision, retired, maxima, violations>>
              /\ pulled' = NoPull /\ eventAfterPull' = FALSE
Idle == UNCHANGED vars
Next == Event \/ PullStart \/ PullFinish \/ Idle
\* A replaced recording epoch is permanently retired for this UI instance.
NoRetiredEpoch == epoch \notin retired
\* Within an epoch the accepted revision never decreases.
NoRevisionRollback == epoch = 0 \/ revision = maxima[epoch]
\* A pull must not replace a newer event with a different epoch.
NoCrossEpochPullClobber == "pull" \notin violations
=============================================================================
