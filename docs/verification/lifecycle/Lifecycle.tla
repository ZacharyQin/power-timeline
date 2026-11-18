------------------------------ MODULE Lifecycle ------------------------------
EXTENDS TLC
CONSTANTS EarlyUnload, EarlyAck, AllowStartupCancel
VARIABLES startup, child, unload, server
vars == <<startup, child, unload, server>>

Init == /\ startup = "spawning" /\ child = "absent"
        /\ unload = "idle" /\ server = "inactive"
Spawn == /\ startup \in {"spawning", "cancellingSpawn"}
         /\ startup' = IF startup = "cancellingSpawn" THEN "cancelling" ELSE "handshake"
         /\ child' = "running" /\ server' = "work" /\ UNCHANGED unload
SpawnFailed == /\ startup \in {"spawning", "cancellingSpawn"}
               /\ startup' = IF startup = "cancellingSpawn" THEN "cancelled" ELSE "failed"
               /\ UNCHANGED <<child, unload, server>>
Ready == /\ startup = "handshake" /\ startup' = "ready"
         /\ UNCHANGED <<child, unload, server>>
CancelStartup == /\ startup \in {"spawning", "handshake"}
                 /\ startup' = CASE startup = "spawning" -> "cancellingSpawn"
                                 [] AllowStartupCancel -> "cancelled"
                                 [] OTHER -> "cancelling"
                 /\ UNCHANGED <<child, unload, server>>
RequestUnload == /\ unload = "idle" /\ unload' = "waiting"
                 /\ UNCHANGED <<startup, child, server>>
StartShutdown == /\ unload = "waiting" /\ startup = "ready" /\ server = "work"
                 /\ unload' = "closing" /\ server' = "joinSampler"
                 /\ UNCHANGED <<startup, child>>
StartStartupCleanup == /\ startup = "cancelling" /\ server = "work"
                       /\ server' = "joinSampler" /\ UNCHANGED <<startup, child, unload>>
JoinSampler == /\ server = "joinSampler" /\ server' = "joinWorkers"
               /\ UNCHANGED <<startup, child, unload>>
JoinWorkers == /\ server = "joinWorkers" /\ server' = "closeEngine"
               /\ UNCHANGED <<startup, child, unload>>
CloseEngine == /\ server = "closeEngine" /\ server' = "closed"
               /\ UNCHANGED <<startup, child, unload>>
Reply == /\ server = "closed" \/ (EarlyAck /\ server = "joinWorkers")
         /\ server' = IF server = "closed" THEN "ack" ELSE "earlyAck"
         /\ UNCHANGED <<startup, child, unload>>
ProcessExit == /\ server = "ack" /\ child = "running" /\ child' = "exited"
               /\ startup' = IF startup = "cancelling" THEN "cancelled" ELSE startup
               /\ UNCHANGED <<unload, server>>
ReturnUnload == /\ (unload = "waiting" /\ (startup \in {"failed", "cancelled"} \/ (EarlyUnload /\ startup = "spawning")))
                   \/ (unload = "closing" /\ child = "exited")
                /\ unload' = "done" /\ UNCHANGED <<startup, child, server>>
Idle == UNCHANGED vars
Next == Spawn \/ SpawnFailed \/ Ready \/ CancelStartup \/ RequestUnload \/ StartShutdown \/ StartStartupCleanup
        \/ JoinSampler \/ JoinWorkers \/ CloseEngine \/ Reply \/ ProcessExit \/ ReturnUnload \/ Idle

\* A successful unload cannot return while spawn is still outstanding or a child is alive.
UnloadReaps == unload = "done" => startup \notin {"spawning", "cancellingSpawn"} /\ child # "running"
\* A stopped reply is sent only after joining workers and closing the engine.
AckAfterClose == server # "earlyAck"
\* Startup cancellation can finish only after resolving spawn and reaping any child.
StartupCancelReaps == startup = "cancelled" => child # "running"
=============================================================================
