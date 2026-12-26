pub mod attribution;
pub mod bluetooth;
pub mod charging;
pub mod cloud_gateway;
pub mod controllers;
pub mod data_storage;
pub mod device_registry;
pub mod diagnostics;
pub mod ed25519;
pub mod engine;
pub mod fan;
pub mod fan_bus;
pub mod games;
pub mod ha_bridge;
pub mod health;
pub mod gamepad_tester;
pub mod hid_watch;
pub mod history;
pub mod icons;
pub mod mango_hud;
pub mod metrics;
pub mod model;
pub mod mqtt;
pub mod power_flow;
pub mod power_info;
pub mod recorder;
pub mod sailing;
pub mod server;
pub mod storage;
pub mod storage_operations;
pub mod system;
pub mod telemetry;
pub mod topology;
pub mod updater;
pub mod util;

#[cfg(all(test, feature = "fixture"))]
mod boundary_native_tests;
#[cfg(all(test, feature = "fixture"))]
mod charge_parity_tests;
#[cfg(all(test, feature = "fixture"))]
mod clear_parity_tests;
#[cfg(all(test, feature = "fixture"))]
mod controller_native_tests;
#[cfg(all(test, feature = "fixture"))]
mod data_native_tests;
#[cfg(all(test, feature = "fixture"))]
mod dbus_native_tests;
#[cfg(all(test, feature = "fixture"))]
mod failure_native_tests;
#[cfg(all(test, feature = "fixture"))]
mod games_native_tests;
#[cfg(all(test, feature = "fixture"))]
mod metadata_parity_tests;
#[cfg(all(test, feature = "fixture"))]
mod native_tests;
#[cfg(all(test, feature = "fixture"))]
mod parity_extra_tests;
#[cfg(all(test, feature = "fixture"))]
mod parity_tests;
#[cfg(all(test, feature = "fixture"))]
mod sensor_parity_tests;
#[cfg(all(test, feature = "fixture"))]
mod storage_parity_tests;
#[cfg(all(test, feature = "fixture"))]
mod gamepad_tester_native_tests;
#[cfg(all(test, feature = "fixture"))]
mod ha_bridge_native_tests;
#[cfg(all(test, feature = "fixture"))]
mod hid_watch_native_tests;
#[cfg(all(test, feature = "fixture"))]
mod topology_native_tests;

#[cfg(all(test, feature = "fixture"))]
mod device_replay_tests;
