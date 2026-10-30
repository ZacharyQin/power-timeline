pub mod attribution;
pub mod charging;
pub mod controllers;
pub mod data_storage;
pub mod engine;
pub mod fan;
pub mod fan_bus;
pub mod games;
pub mod health;
pub mod history;
pub mod icons;
pub mod metrics;
pub mod model;
pub mod power_flow;
pub mod power_info;
pub mod recorder;
pub mod sailing;
pub mod server;
pub mod storage;
pub mod storage_operations;
pub mod system;
pub mod telemetry;
pub mod util;

#[cfg(all(test, feature = "fixture"))]
mod boundary_native_tests;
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
mod native_tests;
