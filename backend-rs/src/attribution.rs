use crate::util::{array, num, text};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

pub const MODEL: &str = "activity-weighted-v1";
fn energy(a: &Value, b: &Value, key: &str, seconds: f64) -> Option<f64> {
    let (a, b) = (num(&a[key])?, num(&b[key])?);
    (a >= 0.0 && b >= 0.0).then_some((a + b) * 0.5 * seconds / 3600.0)
}
fn processes(game: &Value) -> BTreeMap<(i64, i64), &Value> {
    array(&game["processes"])
        .iter()
        .filter_map(|p| Some(((p["pid"].as_i64()?, p["start_ticks"].as_i64()?), p)))
        .collect()
}
fn reason(result: &mut Value, message: &str) {
    result["reasons"]
        .as_array_mut()
        .unwrap()
        .push(json!(message));
}
pub fn between(
    previous: &Value,
    current: &Value,
    previous_games: &[Value],
    games: &[Value],
) -> Value {
    let elapsed =
        num(&current["monotonic"]).unwrap_or(0.0) - num(&previous["monotonic"]).unwrap_or(0.0);
    if elapsed <= 0.0 {
        return json!({});
    }
    let old: BTreeMap<_, _> = previous_games
        .iter()
        .map(|g| (text(&g["game_id"]), g))
        .collect();
    let (cpu_energy, gpu_energy) = (
        energy(previous, current, "cpu_w", elapsed),
        energy(previous, current, "gpu_w", elapsed),
    );
    let mut output = serde_json::Map::new();
    let mut cpu = BTreeMap::new();
    let mut gpu = BTreeMap::new();
    for game in games {
        let id = text(&game["game_id"]);
        let mut result = json!({"cpu_wh":null,"gpu_wh":null,"model":MODEL,"reasons":["uncalibrated_activity_weighting","excludes_screen_soc_and_shared_system"]});
        if let Some(before) = old.get(id) {
            let (old_procs, new_procs) = (processes(before), processes(game));
            let complete = old_procs.keys().eq(new_procs.keys());
            if !complete {
                reason(&mut result, "process_set_changed");
            }
            let total = num(&game["cpu_total_ticks"])
                .zip(num(&before["cpu_total_ticks"]))
                .map(|(b, a)| b - a);
            let ticks: f64 = new_procs
                .iter()
                .filter_map(|(key, p)| {
                    old_procs
                        .get(key)
                        .and_then(|a| num(&p["cpu_ticks"]).zip(num(&a["cpu_ticks"])))
                        .map(|(b, a)| b - a)
                })
                .sum();
            match total {
                Some(total)
                    if complete
                        && total > 0.0
                        && ticks >= 0.0
                        && ticks <= total
                        && cpu_energy.is_some() =>
                {
                    cpu.insert(id.to_string(), ticks / total);
                }
                _ => reason(&mut result, "cpu_interval_incomplete"),
            }
            let (old_clients, clients) = (
                before["gpu_clients"].as_object(),
                game["gpu_clients"].as_object(),
            );
            let old_keys: BTreeSet<_> = old_clients.into_iter().flat_map(|c| c.keys()).collect();
            let keys: BTreeSet<_> = clients.into_iter().flat_map(|c| c.keys()).collect();
            if complete
                && before["gpu_complete"] == true
                && game["gpu_complete"] == true
                && old_keys == keys
                && gpu_energy.is_some()
            {
                let mut occupancy = 0.0;
                let mut valid = true;
                for (key, engines) in clients.into_iter().flatten() {
                    let mut maximum = 0.0f64;
                    for name in ["gfx", "compute"] {
                        let delta = num(&engines[name])
                            .zip(num(&before["gpu_clients"][key][name]))
                            .map(|(b, a)| b - a);
                        match delta {
                            Some(d) if d >= 0.0 => maximum = maximum.max(d),
                            _ => valid = false,
                        }
                    }
                    occupancy += maximum;
                }
                if valid {
                    gpu.insert(id.to_string(), (occupancy / (elapsed * 1e9)).min(1.0));
                } else {
                    reason(&mut result, "gpu_counter_reset");
                }
            } else {
                reason(&mut result, "gpu_interval_incomplete");
            }
        } else {
            reason(&mut result, "first_process_observation");
        }
        output.insert(id.into(), result);
    }
    for (shares, domain, energy, message) in [
        (
            cpu,
            "cpu_wh",
            cpu_energy,
            "concurrent_cpu_activity_normalized",
        ),
        (
            gpu,
            "gpu_wh",
            gpu_energy,
            "concurrent_gpu_occupancy_normalized",
        ),
    ] {
        let scale = shares.values().sum::<f64>().max(1.0);
        for (id, weight) in shares {
            let result = output.get_mut(&id).unwrap();
            result[domain] = json!(energy.map(|e| e * weight / scale));
            if scale > 1.0 {
                reason(result, message);
            }
        }
    }
    Value::Object(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn game(id: &str, ticks: i64, host: i64, gfx: i64, compute: i64) -> Value {
        json!({"game_id":id,"processes":[{"pid":7,"start_ticks":10,"cpu_ticks":ticks}],"cpu_total_ticks":host,
               "gpu_complete":true,"gpu_clients":{"pci/client":{"gfx":gfx,"compute":compute}}})
    }
    #[test]
    fn scheduling_fraction_and_overlapping_engines_use_deltas() {
        let a = json!({"monotonic":1,"cpu_w":10,"gpu_w":20});
        let b = json!({"monotonic":2,"cpu_w":10,"gpu_w":20});
        let result = between(
            &a,
            &b,
            &[game("10", 100, 1000, 5_000_000_000, 1_000_000_000)],
            &[game("10", 125, 1100, 5_100_000_000, 1_400_000_000)],
        );
        assert!((num(&result["10"]["cpu_wh"]).unwrap() - 2.5 / 3600.0).abs() < 1e-12);
        assert!((num(&result["10"]["gpu_wh"]).unwrap() - 8.0 / 3600.0).abs() < 1e-12);
    }
    #[test]
    fn concurrent_claims_never_exceed_domain_energy() {
        let a = json!({"monotonic":1,"cpu_w":10,"gpu_w":20});
        let b = json!({"monotonic":2,"cpu_w":10,"gpu_w":20});
        let result = between(
            &a,
            &b,
            &[game("10", 0, 100, 0, 0), game("20", 0, 100, 0, 0)],
            &[
                game("10", 100, 200, 1_000_000_000, 0),
                game("20", 100, 200, 1_000_000_000, 0),
            ],
        );
        assert!((num(&result["10"]["cpu_wh"]).unwrap() - 5.0 / 3600.0).abs() < 1e-12);
        assert!((num(&result["20"]["gpu_wh"]).unwrap() - 10.0 / 3600.0).abs() < 1e-12);
        assert!(
            array(&result["10"]["reasons"]).contains(&json!("concurrent_cpu_activity_normalized"))
        );
    }
    #[test]
    fn reused_pid_and_reset_counters_do_not_gain_energy() {
        let a = json!({"monotonic":1,"cpu_w":10,"gpu_w":20});
        let b = json!({"monotonic":2,"cpu_w":10,"gpu_w":20});
        let mut new = game("10", 125, 1100, 0, 0);
        new["processes"][0]["start_ticks"] = json!(20);
        let result = between(&a, &b, &[game("10", 100, 1000, 1, 1)], &[new]);
        assert!(result["10"]["cpu_wh"].is_null());
        assert!(result["10"]["gpu_wh"].is_null());
        assert!(array(&result["10"]["reasons"]).contains(&json!("process_set_changed")));
    }
}
