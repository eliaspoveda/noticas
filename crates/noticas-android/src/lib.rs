mod account_actions;
mod auth;
mod conflict;
mod images;
pub mod jni;
pub mod jni_abi;
mod keystore;
mod local_mode;
mod recovery;
mod runtime;
mod sharing;
mod store;
mod sync;

#[cfg(test)]
mod bench_tests;
#[cfg(test)]
mod carry_tests;

pub(crate) use store::{
    commit_store, ok_board_response, write_atomic, AccountState, LocalStore,
};
pub(crate) use sync::{sync_workspace_row, SyncRowError};

// Serialize tests that inspect process-global state (JOURNAL/LONG_GATE/GONE_NOTICES/LAST_ROTATION)
// under cargo's parallel test runner.
#[cfg(test)]
pub(crate) static TEST_SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(test)]
pub(crate) fn hold_test_serial() -> std::sync::MutexGuard<'static, ()> {
    runtime::hold(&TEST_SERIAL)
}
