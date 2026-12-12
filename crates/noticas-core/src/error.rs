use std::fmt;

pub const WORKSPACE_SIZE_ERROR: &str =
    "Noticas is full. Delete completed tasks or notes you no longer need to make room.";
pub const SHARED_LIST_SIZE_ERROR: &str =
    "This shared list is full. Delete some of its tasks, completed ones included, to make room.";
pub const SHARED_CATEGORY_SIZE_ERROR: &str = "This shared category is full.";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkspaceLimitDetail {
    pub message: String,
    pub code: Option<String>,
    pub shared: Option<String>,
    pub list_id: Option<String>,
    pub list_name: Option<String>,
    pub notes: Option<bool>,
    pub shared_list: Option<bool>,
    pub category_name: Option<String>,
}

impl WorkspaceLimitDetail {
    pub fn size() -> Self {
        Self {
            message: WORKSPACE_SIZE_ERROR.to_string(),
            code: Some("size".to_string()),
            shared: None,
            list_id: None,
            list_name: None,
            notes: None,
            shared_list: None,
            category_name: None,
        }
    }

    pub fn shared_list_size(shared: Option<String>) -> Self {
        Self {
            message: SHARED_LIST_SIZE_ERROR.to_string(),
            code: Some("shared-size".to_string()),
            shared,
            list_id: None,
            list_name: None,
            notes: None,
            shared_list: None,
            category_name: None,
        }
    }

    pub fn shared_category_size() -> Self {
        Self {
            message: SHARED_CATEGORY_SIZE_ERROR.to_string(),
            code: Some("shared-size".to_string()),
            shared: None,
            list_id: None,
            list_name: None,
            notes: None,
            shared_list: None,
            category_name: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CoreError {
    WorkspaceLimit(WorkspaceLimitDetail),
    NewerWorkspace,
    StaleListEpoch,
    InvalidSharedList,
    ListGrant(String),
    SharedList { code: String, message: String },
    ImageQuota { shared: bool },
    Zip(String),
    GoogleTasksFile(String),
    Crypto(String),
    InvalidInput(String),
    NotFound(String),
}

impl CoreError {
    pub fn list_grant_default() -> Self {
        Self::ListGrant("This shared list key was not issued by the list’s owner.".to_string())
    }

    pub fn list_grant_unwrap() -> Self {
        Self::ListGrant("This shared list key could not be opened.".to_string())
    }

    pub fn shared_list(code: impl Into<String>) -> Self {
        let code = code.into();
        let message = format!("Sharing failed: {code}");
        Self::SharedList { code, message }
    }

    pub fn error_name(&self) -> &'static str {
        match self {
            Self::WorkspaceLimit(_) => "WorkspaceLimitError",
            Self::NewerWorkspace => "NewerWorkspaceError",
            Self::StaleListEpoch => "StaleListEpochError",
            Self::InvalidSharedList => "InvalidSharedListError",
            Self::ListGrant(_) => "ListGrantError",
            Self::SharedList { .. } => "SharedListError",
            Self::ImageQuota { .. } => "ImageQuotaError",
            Self::Zip(_) => "ZipError",
            Self::GoogleTasksFile(_) => "GoogleTasksFileError",
            Self::Crypto(_) | Self::InvalidInput(_) | Self::NotFound(_) => "Error",
        }
    }

    pub fn error_code(&self) -> Option<&str> {
        match self {
            Self::WorkspaceLimit(d) => d.code.as_deref(),
            Self::SharedList { code, .. } => Some(code.as_str()),
            _ => None,
        }
    }
}

impl fmt::Display for CoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::WorkspaceLimit(d) => write!(f, "{}", d.message),
            Self::NewerWorkspace => write!(f, "This workspace was saved by a newer version of Noticas."),
            Self::StaleListEpoch => write!(f, "This shared list key is older than the one already in use."),
            Self::InvalidSharedList => write!(f, "This shared list’s contents can’t be read."),
            Self::ListGrant(msg) => write!(f, "{msg}"),
            Self::SharedList { message, .. } => write!(f, "{message}"),
            Self::ImageQuota { .. } => write!(f, "Image storage is full."),
            Self::Zip(msg)
            | Self::GoogleTasksFile(msg)
            | Self::Crypto(msg)
            | Self::InvalidInput(msg)
            | Self::NotFound(msg) => write!(f, "{msg}"),
        }
    }
}

impl std::error::Error for CoreError {}

pub type CoreResult<T> = Result<T, CoreError>;
