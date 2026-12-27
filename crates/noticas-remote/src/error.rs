use crate::client::HttpError;
use noticas_core::error::CoreError;
use std::fmt;

pub const UNREACHABLE_SHARE_MSG: &str =
    "Noticas could not be reached. Check your connection and try again.";
pub const SESSION_EXPIRED_MSG: &str = "Session expired. Sign in again.";
pub const RATE_LIMITED_MSG: &str = "Too many requests. Wait a moment and try again.";
pub const SHARE_ACTION_FAILED_MSG: &str = "Sharing action failed. Please try again.";

/// Structured error classification for Supabase auth, REST, RPC, storage, and sharing operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RemoteError {
    /// Transport failure (DNS, socket timeout, TLS, connection reset).
    Offline(String),
    /// HTTP 5xx or status 0 from server.
    ServerUnavailable { status: u16, message: String },
    /// HTTP 401 or expired/invalid user JWT (`PGRST301`, `PGRST302`, `PGRST303`, `bad_jwt`, `session_expired`).
    Unauthorized(String),
    /// HTTP 401 caused by an invalid or disabled Supabase publishable API key rather than the user's JWT.
    InvalidApiKey(String),
    /// HTTP 429 rate limit.
    RateLimited(String),
    /// HTTP 403 or Postgres `42501` permission denied.
    Forbidden {
        code: Option<String>,
        message: String,
    },
    /// Domain-specific sharing limit or state code (`NL001`..`NL010`, `NS001`..`NS005`, `22023`, `23505`).
    ShareCode { code: String, message: String },
    /// Optimistic concurrency / CAS conflict (HTTP 409 or revision mismatch).
    Conflict(String),
    /// Cryptographic or model validation error from `noticas-core`.
    Core(String),
    /// Unexpected wire payload, unclassified 4xx response, or protocol violation.
    Protocol {
        status: Option<u16>,
        code: Option<String>,
        message: String,
    },
}

pub fn map_share_domain_code(code: &str) -> Option<&'static str> {
    match code {
        "NL001" => Some("You have reached the limit on shared lists you can own."),
        "NL002" => {
            Some("This shared list or category already has the maximum number of people.")
        }
        "NL003" => Some("Too many open invites. Wait or cancel an existing invite first."),
        "NL004" => Some("You have reached the limit on shared lists you can join."),
        "NL005" => Some("Not enough room for that shared list."),
        "NL006" => Some("You have reached the limit on shared categories you can own."),
        "NL007" => Some("This shared category already has 30 lists."),
        "NL008" => Some("This shared category's deleted lists are full."),
        "NL009" => Some("This person isn’t accepting invites from you."),
        "NL010" => Some("You have reached the limit on blocked people."),
        "NS001" => Some("The shared list changed while updating. Please try again."),
        "NS002" => Some("Could not remove shared images yet. Please try again."),
        "NS003" => Some("That person can no longer take over this list."),
        "NS005" | "22023" => Some("That invite or request is no longer open."),
        "23505" => Some("That person is already invited or on this list."),
        _ => None,
    }
}

fn is_jwt_auth_code(code: &str) -> bool {
    matches!(
        code,
        "PGRST301"
            | "PGRST302"
            | "PGRST303"
            | "bad_jwt"
            | "session_not_found"
            | "session_expired"
            | "invalid_jwt"
    )
}

impl RemoteError {
    pub fn from_http(err: &HttpError) -> Self {
        match err {
            HttpError::Unreachable(msg) => RemoteError::Offline(msg.clone()),
            HttpError::Status { status, body } => {
                if *status == 0 || *status >= 500 {
                    return RemoteError::ServerUnavailable {
                        status: *status,
                        message: UNREACHABLE_SHARE_MSG.to_string(),
                    };
                }
                let json = err.json_body();
                let code = json
                    .as_ref()
                    .and_then(|j| {
                        j.get("code")
                            .or_else(|| j.get("error_code"))
                            .and_then(|v| v.as_str())
                    })
                    .unwrap_or("");
                let server_msg = json
                    .as_ref()
                    .and_then(|j| {
                        j.get("message")
                            .or_else(|| j.get("msg"))
                            .or_else(|| j.get("error_description"))
                            .and_then(|v| v.as_str())
                    })
                    .unwrap_or("")
                    .trim();

                if *status == 401 {
                    if body.to_ascii_lowercase().contains("api key") {
                        return RemoteError::InvalidApiKey(
                            "Noticas sign-in isn’t available right now. Try again later."
                                .to_string(),
                        );
                    }
                    return RemoteError::Unauthorized(SESSION_EXPIRED_MSG.to_string());
                }

                if is_jwt_auth_code(code) {
                    return RemoteError::Unauthorized(SESSION_EXPIRED_MSG.to_string());
                }

                if *status == 429 {
                    return RemoteError::RateLimited(RATE_LIMITED_MSG.to_string());
                }

                if !code.is_empty() {
                    if let Some(mapped) = map_share_domain_code(code) {
                        return RemoteError::ShareCode {
                            code: code.to_string(),
                            message: mapped.to_string(),
                        };
                    }
                    if code == "42501" {
                        return RemoteError::Forbidden {
                            code: Some("42501".to_string()),
                            message: "Only the owner can perform this action.".to_string(),
                        };
                    }
                }

                if *status == 403 {
                    return RemoteError::Forbidden {
                        code: (!code.is_empty()).then(|| code.to_string()),
                        message: if !server_msg.is_empty() {
                            server_msg.to_string()
                        } else {
                            SHARE_ACTION_FAILED_MSG.to_string()
                        },
                    };
                }

                if *status == 409 {
                    return RemoteError::Conflict(if !server_msg.is_empty() {
                        server_msg.to_string()
                    } else if !body.trim().is_empty() && json.is_none() {
                        body.trim().to_string()
                    } else {
                        SHARE_ACTION_FAILED_MSG.to_string()
                    });
                }

                RemoteError::Protocol {
                    status: Some(*status),
                    code: (!code.is_empty()).then(|| code.to_string()),
                    message: if !server_msg.is_empty() {
                        server_msg.to_string()
                    } else {
                        SHARE_ACTION_FAILED_MSG.to_string()
                    },
                }
            }
        }
    }

    pub fn protocol_msg(msg: impl Into<String>) -> Self {
        RemoteError::Protocol {
            status: None,
            code: None,
            message: msg.into(),
        }
    }

    pub fn is_offline(&self) -> bool {
        matches!(self, RemoteError::Offline(_))
    }

    pub fn is_offline_or_unavailable(&self) -> bool {
        matches!(
            self,
            RemoteError::Offline(_) | RemoteError::ServerUnavailable { .. }
        )
    }

    pub fn is_unauthorized(&self) -> bool {
        matches!(self, RemoteError::Unauthorized(_))
    }

    pub fn is_invalid_api_key(&self) -> bool {
        matches!(self, RemoteError::InvalidApiKey(_))
    }

    pub fn is_rate_limited(&self) -> bool {
        matches!(self, RemoteError::RateLimited(_))
    }

    pub fn is_category_limit(&self) -> bool {
        matches!(self, RemoteError::ShareCode { code, .. } if code == "NL007")
    }

    pub fn is_retryable_rotation(&self) -> bool {
        matches!(self, RemoteError::ShareCode { code, .. } if code == "NS001")
    }

    pub fn is_not_allowed(&self) -> bool {
        matches!(
            self,
            RemoteError::Forbidden {
                code: Some(code),
                ..
            } if code == "42501"
        )
    }

    /// Formats a user-facing error message for sharing and account RPCs, preserving unauthorized
    /// semantics on HTTP 401 / JWT expiry.
    pub fn user_share_message(&self) -> String {
        match self {
            RemoteError::Offline(_) | RemoteError::ServerUnavailable { .. } => {
                UNREACHABLE_SHARE_MSG.to_string()
            }
            RemoteError::Unauthorized(msg) => {
                if msg.is_empty() {
                    SESSION_EXPIRED_MSG.to_string()
                } else {
                    msg.clone()
                }
            }
            RemoteError::InvalidApiKey(msg) => msg.clone(),
            RemoteError::RateLimited(msg) => msg.clone(),
            RemoteError::Forbidden { message, .. } => message.clone(),
            RemoteError::ShareCode { message, .. } => message.clone(),
            RemoteError::Conflict(msg) | RemoteError::Core(msg) => msg.clone(),
            RemoteError::Protocol { message, .. } => {
                if message.is_empty() {
                    SHARE_ACTION_FAILED_MSG.to_string()
                } else {
                    message.clone()
                }
            }
        }
    }
}

impl fmt::Display for RemoteError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.user_share_message())
    }
}

impl std::error::Error for RemoteError {}

impl From<HttpError> for RemoteError {
    fn from(err: HttpError) -> Self {
        RemoteError::from_http(&err)
    }
}

impl From<&HttpError> for RemoteError {
    fn from(err: &HttpError) -> Self {
        RemoteError::from_http(err)
    }
}

impl From<CoreError> for RemoteError {
    fn from(err: CoreError) -> Self {
        RemoteError::Core(err.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_401_variants_as_unauthorized_except_api_key() {
        for body in [
            "",
            "Unauthorized",
            r#"{"message":"Unauthorized"}"#,
            r#"{"code":"PGRST301","message":"JWT expired"}"#,
            r#"{"msg":"Invalid JWT"}"#,
        ] {
            let http = HttpError::Status {
                status: 401,
                body: body.to_string(),
            };
            let err = RemoteError::from_http(&http);
            assert!(err.is_unauthorized(), "expected Unauthorized for body {body:?}, got {err:?}");
            assert_eq!(err.user_share_message(), SESSION_EXPIRED_MSG);
        }

        let api_key_err = RemoteError::from_http(&HttpError::Status {
            status: 401,
            body: r#"{"message":"Invalid API key"}"#.to_string(),
        });
        assert!(api_key_err.is_invalid_api_key());
        assert!(!api_key_err.is_unauthorized());
    }

    #[test]
    fn classifies_domain_codes_rate_limits_and_offline() {
        let offline = RemoteError::from_http(&HttpError::Unreachable("dns".into()));
        assert!(offline.is_offline());
        assert!(offline.is_offline_or_unavailable());
        assert_eq!(offline.user_share_message(), UNREACHABLE_SHARE_MSG);

        let down = RemoteError::from_http(&HttpError::Status {
            status: 502,
            body: String::new(),
        });
        assert!(down.is_offline_or_unavailable());
        assert_eq!(down.user_share_message(), UNREACHABLE_SHARE_MSG);

        let rl = RemoteError::from_http(&HttpError::Status {
            status: 429,
            body: r#"{"message":"slow down"}"#.into(),
        });
        assert!(rl.is_rate_limited());
        assert_eq!(rl.user_share_message(), RATE_LIMITED_MSG);

        let nl007 = RemoteError::from_http(&HttpError::Status {
            status: 400,
            body: r#"{"code":"NL007"}"#.into(),
        });
        assert!(nl007.is_category_limit());
        assert_eq!(
            nl007.user_share_message(),
            "This shared category already has 30 lists."
        );

        let ns001 = RemoteError::from_http(&HttpError::Status {
            status: 400,
            body: r#"{"code":"NS001"}"#.into(),
        });
        assert!(ns001.is_retryable_rotation());

        let forbidden = RemoteError::from_http(&HttpError::Status {
            status: 403,
            body: r#"{"code":"42501"}"#.into(),
        });
        assert!(forbidden.is_not_allowed());
        assert_eq!(
            forbidden.user_share_message(),
            "Only the owner can perform this action."
        );
    }
}
