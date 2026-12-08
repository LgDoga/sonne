use std::{
    cmp::Ordering as CmpOrdering,
    collections::HashMap,
    sync::{Arc, Condvar, Mutex},
    time::{Duration, Instant},
};

use serde::Deserialize;
use tauri::State;
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Priority {
    Interactive = 0,
    Agent = 1,
    Background = 2,
}

impl TryFrom<&str> for Priority {
    type Error = String;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        match value {
            "interactive" => Ok(Self::Interactive),
            "agent" => Ok(Self::Agent),
            "background" => Ok(Self::Background),
            _ => Err("Unknown Ollama scheduler priority".into()),
        }
    }
}

#[derive(Clone, Debug)]
struct Waiter {
    id: String,
    owner: String,
    priority: Priority,
    sequence: u64,
}

#[derive(Clone, Debug)]
struct ActiveLease {
    token: String,
    owner: String,
    request_id: String,
    expires_at: Instant,
}

#[derive(Default)]
struct SchedulerState {
    active: Option<ActiveLease>,
    waiters: Vec<Waiter>,
    cancelled_requests: HashMap<(String, String), Instant>,
    next_sequence: u64,
}
const CANCELLATION_TTL: Duration = Duration::from_secs(600);
const MAX_CANCELLATION_RECORDS: usize = 4096;
const LEASE_TTL: Duration = Duration::from_secs(120);

#[derive(Clone, Default)]
pub struct OllamaScheduler {
    inner: Arc<(Mutex<SchedulerState>, Condvar)>,
}

impl OllamaScheduler {
    fn prune_cancellations(state: &mut SchedulerState, now: Instant) {
        state
            .cancelled_requests
            .retain(|_, expires_at| *expires_at > now);
    }

    fn remember_cancellation(state: &mut SchedulerState, key: (String, String), now: Instant) {
        Self::prune_cancellations(state, now);

        if !state.cancelled_requests.contains_key(&key)
            && state.cancelled_requests.len() >= MAX_CANCELLATION_RECORDS
        {
            if let Some(oldest) = state
                .cancelled_requests
                .iter()
                .min_by(|left, right| left.1.cmp(right.1))
                .map(|(key, _)| key.clone())
            {
                state.cancelled_requests.remove(&oldest);
            }
        }

        state.cancelled_requests.insert(key, now + CANCELLATION_TTL);
    }

    pub(crate) fn acquire_request(
        &self,
        owner: String,
        request_id: String,
        priority: &str,
        timeout: Duration,
    ) -> Result<String, String> {
        self.acquire(owner, request_id, Priority::try_from(priority)?, timeout)
    }

    fn acquire(
        &self,
        owner: String,
        request_id: String,
        priority: Priority,
        timeout: Duration,
    ) -> Result<String, String> {
        if owner.is_empty() || owner.len() > 128 || request_id.is_empty() || request_id.len() > 128
        {
            return Err("Invalid Ollama scheduler owner or request ID".into());
        }

        let key = (owner.clone(), request_id.clone());
        let deadline = Instant::now() + timeout;
        let (lock, changed) = &*self.inner;
        let mut state = lock.lock().map_err(|_| "Ollama scheduler lock poisoned")?;

        Self::prune_cancellations(&mut state, Instant::now());

        // Cancellation may arrive before the blocking acquire worker starts.
        if state.cancelled_requests.remove(&key).is_some() {
            return Err("Ollama scheduler request was cancelled".into());
        }

        if state
            .waiters
            .iter()
            .any(|waiter| waiter.owner == owner && waiter.id == request_id)
            || state
                .active
                .as_ref()
                .is_some_and(|lease| lease.owner == owner && lease.request_id == request_id)
        {
            return Err("Duplicate Ollama scheduler request ID".into());
        }

        let sequence = state.next_sequence;
        state.next_sequence = state.next_sequence.wrapping_add(1);
        state.waiters.push(Waiter {
            id: request_id.clone(),
            owner: owner.clone(),
            priority,
            sequence,
        });

        loop {
            let now = Instant::now();

            // A cancellation can also arrive while this worker is waiting.
            if state.cancelled_requests.remove(&key).is_some() {
                state
                    .waiters
                    .retain(|waiter| waiter.owner != owner || waiter.id != request_id);
                changed.notify_all();
                return Err("Ollama scheduler request was cancelled".into());
            }

            if state
                .active
                .as_ref()
                .is_some_and(|lease| now >= lease.expires_at)
            {
                state.active = None;
                changed.notify_all();
            }

            let selected = state
                .waiters
                .iter()
                .min_by(|left, right| {
                    let priority = (left.priority as u8).cmp(&(right.priority as u8));
                    if priority == CmpOrdering::Equal {
                        left.sequence.cmp(&right.sequence)
                    } else {
                        priority
                    }
                })
                .is_some_and(|waiter| waiter.owner == owner && waiter.id == request_id);

            if state.active.is_none() && selected {
                state
                    .waiters
                    .retain(|waiter| waiter.owner != owner || waiter.id != request_id);

                let token = Uuid::new_v4().to_string();
                state.active = Some(ActiveLease {
                    token: token.clone(),
                    owner,
                    request_id,
                    expires_at: now + LEASE_TTL,
                });
                return Ok(token);
            }

            if now >= deadline {
                state
                    .waiters
                    .retain(|waiter| waiter.owner != owner || waiter.id != request_id);
                changed.notify_all();
                return Err("Timed out waiting for the shared Ollama scheduler".into());
            }

            let wait = deadline
                .saturating_duration_since(now)
                .min(Duration::from_millis(250));

            let (next, _) = changed
                .wait_timeout(state, wait)
                .map_err(|_| "Ollama scheduler lock poisoned")?;
            state = next;
        }
    }

    pub(crate) fn release(&self, owner: &str, token: &str) -> Result<(), String> {
        let (lock, changed) = &*self.inner;
        let mut state = lock.lock().map_err(|_| "Ollama scheduler lock poisoned")?;

        let expired = state.active.as_ref().is_some_and(|active| {
            active.owner == owner && active.token == token && Instant::now() >= active.expires_at
        });

        if expired {
            state.active = None;
            changed.notify_all();
            return Err("Ollama scheduler lease has expired".into());
        }

        match state.active.as_ref() {
            Some(active) if active.owner == owner && active.token == token => {
                state.active = None;
                changed.notify_all();
                Ok(())
            }
            Some(_) => Err("Ollama scheduler lease owner or token mismatch".into()),
            None => Err("Ollama scheduler has no active lease".into()),
        }
    }

    pub(crate) fn renew(&self, owner: &str, token: &str) -> Result<(), String> {
        let (lock, changed) = &*self.inner;
        let mut state = lock.lock().map_err(|_| "Ollama scheduler lock poisoned")?;

        let expired = state.active.as_ref().is_some_and(|active| {
            active.owner == owner && active.token == token && Instant::now() >= active.expires_at
        });

        if expired {
            state.active = None;
            changed.notify_all();
            return Err("Ollama scheduler lease has expired".into());
        }

        match state.active.as_mut() {
            Some(active) if active.owner == owner && active.token == token => {
                active.expires_at = Instant::now() + LEASE_TTL;
                changed.notify_all();
                Ok(())
            }
            _ => Err("Ollama scheduler lease expired or owner/token mismatch".into()),
        }
    }

    pub(crate) fn cancel_waiting(&self, owner: &str, request_id: &str) -> bool {
        if owner.is_empty() || owner.len() > 128 || request_id.is_empty() || request_id.len() > 128
        {
            return false;
        }

        let (lock, changed) = &*self.inner;
        let Ok(mut state) = lock.lock() else {
            return false;
        };

        let key = (owner.to_string(), request_id.to_string());
        let now = Instant::now();

        state
            .waiters
            .retain(|waiter| waiter.owner != owner || waiter.id != request_id);

        // Revoke a lease granted just before the cancellation reached the host.
        if state
            .active
            .as_ref()
            .is_some_and(|active| active.owner == owner && active.request_id == request_id)
        {
            state.active = None;
        }

        // Keep a bounded, expiring record for cancellation-before-registration
        // and cancellation racing with delivery of an acquired token.
        Self::remember_cancellation(&mut state, key, now);
        changed.notify_all();
        true
    }

    pub(crate) fn release_owner(&self, owner: &str) {
        let (lock, changed) = &*self.inner;
        if let Ok(mut state) = lock.lock() {
            state.waiters.retain(|waiter| waiter.owner != owner);

            if state
                .active
                .as_ref()
                .is_some_and(|active| active.owner == owner)
            {
                state.active = None;
            }

            state
                .cancelled_requests
                .retain(|(cancelled_owner, _), _| cancelled_owner != owner);

            changed.notify_all();
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcquireArgs {
    owner: String,
    request_id: String,
    priority: String,
    timeout_ms: Option<u64>,
}

#[tauri::command]
pub async fn ollama_scheduler_acquire(
    scheduler: State<'_, OllamaScheduler>,
    args: AcquireArgs,
) -> Result<String, String> {
    let scheduler = scheduler.inner().clone();
    let priority = Priority::try_from(args.priority.as_str())?;
    let timeout = Duration::from_millis(args.timeout_ms.unwrap_or(180_000).clamp(1_000, 600_000));
    tauri::async_runtime::spawn_blocking(move || {
        scheduler.acquire(args.owner, args.request_id, priority, timeout)
    })
    .await
    .map_err(|error| format!("Ollama scheduler worker failed: {error}"))?
}

#[tauri::command]
pub fn ollama_scheduler_release(
    scheduler: State<'_, OllamaScheduler>,
    owner: String,
    token: String,
) -> Result<(), String> {
    scheduler.release(&owner, &token)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grants_a_single_lease_and_rejects_wrong_owner_release() {
        let scheduler = OllamaScheduler::default();
        let token = scheduler
            .acquire(
                "frontend".into(),
                "one".into(),
                Priority::Interactive,
                Duration::from_secs(1),
            )
            .unwrap();

        assert!(scheduler.release("agent", &token).is_err());
        scheduler.release("frontend", &token).unwrap();
    }

    #[test]
    fn higher_priority_waiter_is_selected_before_lower_priority_waiter() {
        let scheduler = OllamaScheduler::default();
        let first = scheduler
            .acquire(
                "holder".into(),
                "holder".into(),
                Priority::Interactive,
                Duration::from_secs(1),
            )
            .unwrap();

        let low_scheduler = scheduler.clone();
        let low = std::thread::spawn(move || {
            low_scheduler.acquire(
                "background".into(),
                "low".into(),
                Priority::Background,
                Duration::from_secs(2),
            )
        });

        std::thread::sleep(Duration::from_millis(30));

        let high_scheduler = scheduler.clone();
        let high = std::thread::spawn(move || {
            high_scheduler.acquire(
                "chat".into(),
                "high".into(),
                Priority::Interactive,
                Duration::from_secs(2),
            )
        });

        std::thread::sleep(Duration::from_millis(30));
        scheduler.release("holder", &first).unwrap();

        let high_token = high.join().unwrap().unwrap();
        scheduler.release("chat", &high_token).unwrap();

        let low_token = low.join().unwrap().unwrap();
        scheduler.release("background", &low_token).unwrap();
    }

    #[test]
    fn timed_out_waiter_does_not_block_later_requests() {
        let scheduler = OllamaScheduler::default();
        let first = scheduler
            .acquire(
                "holder".into(),
                "holder".into(),
                Priority::Interactive,
                Duration::from_secs(1),
            )
            .unwrap();

        let result = scheduler.acquire(
            "waiting".into(),
            "waiter".into(),
            Priority::Agent,
            Duration::from_millis(20),
        );

        assert!(result.unwrap_err().contains("Timed out"));
        scheduler.release("holder", &first).unwrap();

        let token = scheduler
            .acquire(
                "next".into(),
                "next".into(),
                Priority::Interactive,
                Duration::from_secs(1),
            )
            .unwrap();
        scheduler.release("next", &token).unwrap();
    }

    #[test]
    fn cancellation_before_registration_is_observed_by_later_acquire() {
        let scheduler = OllamaScheduler::default();

        assert!(scheduler.cancel_waiting("agent-runtime", "not-registered"));

        let result = scheduler.acquire(
            "agent-runtime".into(),
            "not-registered".into(),
            Priority::Agent,
            Duration::from_secs(1),
        );

        assert!(result.unwrap_err().contains("cancelled"));
        assert!(
            scheduler
                .inner
                .0
                .lock()
                .unwrap()
                .cancelled_requests
                .is_empty()
        );
    }

    #[test]
    fn cancellation_revokes_a_lease_already_granted_to_that_request() {
        let scheduler = OllamaScheduler::default();
        let token = scheduler
            .acquire(
                "agent-runtime".into(),
                "request-1".into(),
                Priority::Agent,
                Duration::from_secs(1),
            )
            .unwrap();

        assert!(scheduler.cancel_waiting("agent-runtime", "request-1"));
        assert!(scheduler.release("agent-runtime", &token).is_err());

        let next = scheduler
            .acquire(
                "frontend".into(),
                "request-2".into(),
                Priority::Interactive,
                Duration::from_secs(1),
            )
            .unwrap();
        scheduler.release("frontend", &next).unwrap();
    }

    #[test]
    fn cancellation_records_are_bounded_and_expire() {
        let scheduler = OllamaScheduler::default();
        let (lock, _) = &*scheduler.inner;
        let mut state = lock.lock().unwrap();

        state.cancelled_requests.insert(
            ("old-owner".into(), "old-request".into()),
            Instant::now() - Duration::from_secs(1),
        );

        OllamaScheduler::prune_cancellations(&mut state, Instant::now());

        assert!(state.cancelled_requests.is_empty());
    }

    #[test]
    fn process_cleanup_releases_its_active_lease_and_waiters() {
        let scheduler = OllamaScheduler::default();
        let _token = scheduler
            .acquire(
                "agent-runtime".into(),
                "active".into(),
                Priority::Agent,
                Duration::from_secs(1),
            )
            .unwrap();

        scheduler.release_owner("agent-runtime");

        let token = scheduler
            .acquire(
                "frontend".into(),
                "next".into(),
                Priority::Interactive,
                Duration::from_secs(1),
            )
            .unwrap();
        scheduler.release("frontend", &token).unwrap();
    }

    #[test]
    fn expired_lease_cannot_be_renewed_or_released() {
        let scheduler = OllamaScheduler::default();
        let token = scheduler
            .acquire(
                "renderer".into(),
                "old".into(),
                Priority::Interactive,
                Duration::from_secs(1),
            )
            .unwrap();

        {
            let (lock, _) = &*scheduler.inner;
            let mut state = lock.lock().unwrap();
            state.active.as_mut().unwrap().expires_at = Instant::now() - Duration::from_secs(1);
        }

        assert!(scheduler.renew("renderer", &token).is_err());
        assert!(scheduler.release("renderer", &token).is_err());

        let next = scheduler
            .acquire(
                "agent-runtime".into(),
                "new".into(),
                Priority::Agent,
                Duration::from_secs(1),
            )
            .unwrap();

        scheduler.renew("agent-runtime", &next).unwrap();
        scheduler.release("agent-runtime", &next).unwrap();
    }

    #[test]
    fn cancellation_of_another_owners_request_does_not_revoke_the_lease() {
        let scheduler = OllamaScheduler::default();
        let token = scheduler
            .acquire(
                "agent-runtime".into(),
                "same-id".into(),
                Priority::Agent,
                Duration::from_secs(1),
            )
            .unwrap();

        assert!(scheduler.cancel_waiting("frontend", "same-id"));
        scheduler.renew("agent-runtime", &token).unwrap();
        scheduler.release("agent-runtime", &token).unwrap();
    }
}

#[tauri::command]
pub fn ollama_scheduler_renew(
    scheduler: State<'_, OllamaScheduler>,
    owner: String,
    token: String,
) -> Result<(), String> {
    scheduler.renew(&owner, &token)
}

#[tauri::command]
pub fn ollama_scheduler_cancel(
    scheduler: State<'_, OllamaScheduler>,
    owner: String,
    request_id: String,
) -> bool {
    scheduler.cancel_waiting(&owner, &request_id)
}
