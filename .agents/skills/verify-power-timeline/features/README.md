# Power Timeline feature map

Use the [verification skill](../SKILL.md) to choose and run these journeys. Check the named cases in `tests/browser/cases.json`; `tests/browser/suite.ts` exercises the controls. Use the [coverage inventory](../../../../TESTING.md#coverage-inventory) for module-to-test details.

| Changed behavior | User journey |
|---|---|
| Live samples, power flow, thermal artwork, QAM order, native charge limit | [Quick Access](quick-access.md) |
| Timeline, component temperatures, game history, energy, battery health and power information | [History and sessions](history.md) |
| Usage, clear and cancel, recovered results, icons, settings and licenses | [Storage and settings](storage.md) |
| Charging thresholds, AC transitions, controller ownership and recovery | [Sailing Mode](sailing.md) |
| Fan status, manual maximum, external ownership and restoration | [Fan control](fan.md) |
| Steam Deck & external controller diagnostics, Scroll Lock, adaptive triggers, LEDs, Joy-Con fallback | [Gamepad tester](gamepad-tester.md) |

Startup, unload, data migration, build and source rebuild are cross-cutting checks, not separate user journeys. Select all affected journeys for changes to shared host, data or navigation code. Before publishing a new build, follow the existing full and cold-rebuild gates in the skill.
