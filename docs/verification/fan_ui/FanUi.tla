------------------------------- MODULE FanUi -------------------------------
EXTENDS TLC

CONSTANTS
    LumpAttribution,
    BlameUnverifiedPlugin,
    ToastOnPassiveConflict,
    DropPreemptionToast,
    LeaveConflictTabsEnabled,
    ShowHealthyOnConflict,
    RetainStaleConflictSession

ENVIRONMENTS == {
    "os_auto",
    "ec_auto",
    "download_mode",
    "service_transition",
    "external_fantastic",
    "external_powertools_idle",
    "hw_fault",
    "service_failed"
}

VARIABLES
    env,
    owned,
    sessionLocked,
    uiOpen,
    uiSynced,
    phase,
    reason,
    ownerHint,
    tabsDisabled,
    selectedTab,
    inlineBanner,
    qamBadge,
    hwBadge,
    lastTrigger,
    wasOwnedBefore,
    toast

vars == <<
    env, owned, sessionLocked, uiOpen, uiSynced,
    phase, reason, ownerHint, tabsDisabled, selectedTab, inlineBanner,
    qamBadge, hwBadge, lastTrigger, wasOwnedBefore, toast
>>

DerivedPhase(e, isOwned) ==
    IF e \in {"hw_fault", "service_failed"} THEN "error"
    ELSE IF e \in {"download_mode", "service_transition", "external_fantastic", "external_powertools_idle"} THEN "conflict"
    ELSE IF isOwned THEN "maximum"
    ELSE "automatic"

DerivedReason(e) ==
    IF e = "hw_fault" THEN "fan_fault"
    ELSE IF e = "service_failed" THEN "service_failed"
    ELSE IF e = "download_mode" THEN (IF LumpAttribution THEN "external_control" ELSE "download_mode")
    ELSE IF e = "service_transition" THEN (IF LumpAttribution THEN "external_control" ELSE "service_transition")
    ELSE IF e \in {"external_fantastic", "external_powertools_idle"} THEN "external_control"
    ELSE "none"

DerivedHint(e, r) ==
    IF r # "external_control" THEN "none"
    ELSE IF e = "external_fantastic" THEN "fantastic"
    ELSE IF e = "external_powertools_idle" /\ BlameUnverifiedPlugin THEN "powertools"
    ELSE "none"

DerivedSelected(ph) ==
    IF ph = "automatic" THEN "automatic"
    ELSE IF ph = "maximum" THEN "maximum"
    ELSE "none"

DerivedTabsDisabled(ph) ==
    IF LeaveConflictTabsEnabled THEN FALSE
    ELSE ph \notin {"automatic", "maximum"}

DerivedBanner(ph) == ph \in {"conflict", "error"}

DerivedQamBadge(ph, r) ==
    IF ShowHealthyOnConflict THEN "healthy"
    ELSE IF ph \in {"automatic", "maximum"} THEN "healthy"
    ELSE IF ph = "conflict" /\ r = "download_mode" THEN "system_owned"
    ELSE IF ph = "conflict" /\ r = "service_transition" THEN "switching"
    ELSE IF ph = "conflict" THEN "yielded"
    ELSE "fault"

DerivedHwBadge(ph, r) ==
    IF ph \in {"automatic", "maximum"} THEN "auto_or_max"
    ELSE IF ph = "conflict" /\ r = "download_mode" THEN "system_owned"
    ELSE IF ph = "conflict" /\ r = "service_transition" THEN "switching"
    ELSE IF ph = "conflict" THEN "yielded"
    ELSE "fault"

DerivedToast(ph, trig, prevOwn) ==
    IF ph = "error" THEN "error_toast"
    ELSE IF ph = "conflict" THEN
        IF trig = "passive" /\ ~prevOwn THEN
            (IF ToastOnPassiveConflict THEN "error_toast" ELSE "none")
        ELSE
            (IF prevOwn /\ DropPreemptionToast THEN "none" ELSE "notice_toast")
    ELSE "none"

ProjectUi(ph, r, hint, trig, prevOwn) ==
    /\ phase' = ph
    /\ reason' = r
    /\ ownerHint' = hint
    /\ tabsDisabled' = DerivedTabsDisabled(ph)
    /\ selectedTab' = DerivedSelected(ph)
    /\ inlineBanner' = DerivedBanner(ph)
    /\ qamBadge' = DerivedQamBadge(ph, r)
    /\ hwBadge' = DerivedHwBadge(ph, r)
    /\ lastTrigger' = trig
    /\ wasOwnedBefore' = prevOwn
    /\ toast' = DerivedToast(ph, trig, prevOwn)

Init ==
    /\ env \in ENVIRONMENTS
    /\ owned = FALSE
    /\ sessionLocked = FALSE
    /\ uiOpen = FALSE
    /\ uiSynced = FALSE
    /\ phase = "closed"
    /\ reason = "none"
    /\ ownerHint = "none"
    /\ tabsDisabled = TRUE
    /\ selectedTab = "none"
    /\ inlineBanner = FALSE
    /\ qamBadge = "none"
    /\ hwBadge = "none"
    /\ lastTrigger = "none"
    /\ wasOwnedBefore = FALSE
    /\ toast = "none"

\* Opening QAM Fan detail or Hardware Fan probe performs a passive status read.
\* sessionLocked models retaining self.session after a conflict termination (active = false).
OpenUi ==
    /\ ~uiOpen
    /\ LET stale == (sessionLocked /\ ~owned)
           ph == IF stale THEN "conflict" ELSE DerivedPhase(env, owned)
           r == IF stale THEN "external_control" ELSE DerivedReason(env)
           h == IF stale THEN "none" ELSE DerivedHint(env, r)
       IN /\ uiOpen' = TRUE
          /\ uiSynced' = TRUE
          /\ sessionLocked' = (IF ph = "conflict" /\ RetainStaleConflictSession THEN sessionLocked ELSE FALSE)
          /\ ProjectUi(ph, r, h, "passive", FALSE)
          /\ UNCHANGED <<env, owned>>

CloseUi ==
    /\ uiOpen
    /\ uiOpen' = FALSE
    /\ uiSynced' = FALSE
    /\ phase' = "closed"
    /\ reason' = "none"
    /\ ownerHint' = "none"
    /\ tabsDisabled' = TRUE
    /\ selectedTab' = "none"
    /\ inlineBanner' = FALSE
    /\ qamBadge' = "none"
    /\ hwBadge' = "none"
    /\ lastTrigger' = "none"
    /\ wasOwnedBefore' = FALSE
    /\ toast' = "none"
    /\ UNCHANGED <<env, owned, sessionLocked>>

\* External SteamOS / plugin / hardware state changes asynchronously.
EnvChange ==
    \E nextEnv \in ENVIRONMENTS \ {env} :
        /\ env' = nextEnv
        /\ owned' = (IF nextEnv \in {"os_auto", "ec_auto"} THEN owned ELSE FALSE)
        /\ uiSynced' = FALSE
        /\ UNCHANGED <<sessionLocked, uiOpen, phase, reason, ownerHint, tabsDisabled, selectedTab, inlineBanner, qamBadge, hwBadge, lastTrigger, wasOwnedBefore, toast>>

\* 2-second passive status() poll while UI is open.
PassivePoll ==
    /\ uiOpen
    /\ LET prevOwn == (phase = "maximum")
           stale == (sessionLocked /\ ~owned)
           ph == IF stale THEN "conflict" ELSE DerivedPhase(env, owned)
           r == IF stale THEN "external_control" ELSE DerivedReason(env)
           h == IF stale THEN "none" ELSE DerivedHint(env, r)
       IN /\ uiSynced' = TRUE
          /\ sessionLocked' = (IF ph = "conflict" THEN (RetainStaleConflictSession /\ (prevOwn \/ sessionLocked)) ELSE FALSE)
          /\ ProjectUi(ph, r, h, "passive", prevOwn)
          /\ UNCHANGED <<env, owned, uiOpen>>

\* User clicks Maximum speed while tabs are enabled (including race where env changed right before RPC).
UserClickMaximum ==
    /\ uiOpen /\ ~tabsDisabled /\ selectedTab # "maximum"
    /\ IF env \in {"os_auto", "ec_auto"} THEN
           /\ owned' = TRUE
           /\ sessionLocked' = FALSE
           /\ uiSynced' = TRUE
           /\ ProjectUi("maximum", "none", "none", "user_action", FALSE)
           /\ UNCHANGED <<env, uiOpen>>
       ELSE
           LET ph == DerivedPhase(env, FALSE)
               r == DerivedReason(env)
               h == DerivedHint(env, r)
           IN /\ owned' = FALSE
              /\ sessionLocked' = (ph = "conflict" /\ RetainStaleConflictSession)
              /\ uiSynced' = TRUE
              /\ ProjectUi(ph, r, h, "user_action", FALSE)
              /\ UNCHANGED <<env, uiOpen>>

\* User clicks System Automatic while tabs are enabled.
UserClickAutomatic ==
    /\ uiOpen /\ ~tabsDisabled /\ selectedTab # "automatic"
    /\ owned' = FALSE
    /\ LET ph == DerivedPhase(env, FALSE)
           r == DerivedReason(env)
           h == DerivedHint(env, r)
       IN /\ sessionLocked' = FALSE
          /\ uiSynced' = TRUE
          /\ ProjectUi(ph, r, h, "user_action", phase = "maximum")
          /\ UNCHANGED <<env, uiOpen>>

Idle == UNCHANGED vars

Next ==
    \/ OpenUi
    \/ CloseUi
    \/ EnvChange
    \/ PassivePoll
    \/ UserClickMaximum
    \/ UserClickAutomatic
    \/ Idle

\* 1. Download mode, service transition, external manual target, and service/hw faults keep distinct reasons.
AccurateAttribution ==
    (uiOpen /\ uiSynced /\ ~sessionLocked) =>
        /\ (env = "download_mode" => (phase = "conflict" /\ reason = "download_mode"))
        /\ (env = "service_transition" => (phase = "conflict" /\ reason = "service_transition"))
        /\ (env \in {"external_fantastic", "external_powertools_idle"} => (phase = "conflict" /\ reason = "external_control"))
        /\ (env = "hw_fault" => (phase = "error" /\ reason = "fan_fault"))
        /\ (env = "service_failed" => (phase = "error" /\ reason = "service_failed"))

\* 2. Multi-purpose plugins (e.g. PowerTools idle daemon) are never falsely blamed as fan owner.
ConservativeOwnerHint ==
    uiOpen =>
        /\ ownerHint # "powertools"
        /\ (ownerHint = "fantastic" => (phase = "conflict" /\ reason = "external_control"))

\* 3. Opening or polling UI passively during a non-owned conflict never spams a system toast.
PassiveConflictSilence ==
    (uiOpen /\ phase = "conflict" /\ lastTrigger = "passive" /\ ~wasOwnedBefore) =>
        toast = "none"

\* 4. Losing an actively owned Maximum session to conflict notifies the user with a yield notice toast.
ActivePreemptionNotified ==
    (uiOpen /\ phase = "conflict" /\ wasOwnedBefore) =>
        toast = "notice_toast"

\* 5. Unselected tabs are always disabled (never clickable with silent no-op) and paired with an inline banner.
TabLockAndBannerCoherence ==
    uiOpen =>
        /\ (selectedTab = "none" <=> tabsDisabled)
        /\ (tabsDisabled <=> inlineBanner)

\* 6. QAM detail sheet and Hardware page never show green Healthy during conflict or fault.
CrossSurfaceStatusAlignment ==
    uiOpen =>
        /\ (qamBadge = "healthy" <=> phase \in {"automatic", "maximum"})
        /\ (phase \in {"conflict", "error"} =>
            (qamBadge = hwBadge /\ qamBadge \in {"system_owned", "switching", "yielded", "fault"}))

\* 7. Releasing external/download conflict allows the next poll to recover Automatic mode and unlock tabs.
AutoRecoverAfterConflictRelease ==
    (uiOpen /\ uiSynced /\ env \in {"os_auto", "ec_auto"} /\ ~owned) =>
        (phase = "automatic" /\ ~tabsDisabled)
=============================================================================
