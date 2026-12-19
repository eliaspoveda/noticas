use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SharedListRow {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub epoch: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub generation: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ciphertext: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotation_due: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_at: Option<String>,
}

impl SharedListRow {
    pub fn from_value(v: &Value) -> Option<Self> {
        serde_json::from_value(v.clone()).ok()
    }

    pub fn vec_from_value(v: Value) -> Option<Vec<Self>> {
        serde_json::from_value(v).ok()
    }

    pub fn is_deleted(&self) -> bool {
        self.deleted_at.is_some()
    }

    pub fn is_rotation_due(&self) -> bool {
        self.rotation_due == Some(true)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SharedCategoryRow {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub epoch: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub generation: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ciphertext: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotation_due: Option<bool>,
}

impl SharedCategoryRow {
    pub fn from_value(v: &Value) -> Option<Self> {
        serde_json::from_value(v.clone()).ok()
    }

    pub fn vec_from_value(v: Value) -> Option<Vec<Self>> {
        serde_json::from_value(v).ok()
    }

    pub fn is_rotation_due(&self) -> bool {
        self.rotation_due == Some(true)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ListMemberRow {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub list_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub epoch: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wrapped_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signature: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accepted_at: Option<String>,
}

impl ListMemberRow {
    pub fn from_value(v: &Value) -> Option<Self> {
        serde_json::from_value(v.clone()).ok()
    }

    pub fn vec_from_value(v: Value) -> Option<Vec<Self>> {
        serde_json::from_value(v).ok()
    }

    pub fn is_accepted(&self) -> bool {
        self.accepted_at.is_some()
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CategoryMemberRow {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub epoch: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wrapped_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signature: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accepted_at: Option<String>,
}

impl CategoryMemberRow {
    pub fn from_value(v: &Value) -> Option<Self> {
        serde_json::from_value(v.clone()).ok()
    }

    pub fn vec_from_value(v: Value) -> Option<Vec<Self>> {
        serde_json::from_value(v).ok()
    }

    pub fn is_accepted(&self) -> bool {
        self.accepted_at.is_some()
    }
}

fn default_epoch_one() -> i64 {
    1
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HandedOverPin {
    #[serde(default)]
    pub owner: String,
    #[serde(default, rename = "signingKey")]
    pub signing_key: String,
    #[serde(default = "default_epoch_one")]
    pub epoch: i64,
}

fn is_not_true(v: &Option<bool>) -> bool {
    *v != Some(true)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SharedPin {
    #[serde(default)]
    pub owner: String,
    #[serde(default, rename = "signingKey")]
    pub signing_key: String,
    #[serde(default = "default_epoch_one")]
    pub epoch: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub members: Option<Vec<Value>>,
    #[serde(default, skip_serializing_if = "is_not_true")]
    pub viewer: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(default, rename = "handedOver", skip_serializing_if = "Option::is_none")]
    pub handed_over: Option<HandedOverPin>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl SharedPin {
    pub fn from_value(v: &Value) -> Option<Self> {
        serde_json::from_value(v.clone()).ok()
    }

    pub fn to_value(&self) -> Value {
        serde_json::to_value(self).unwrap_or(Value::Null)
    }

    pub fn is_viewer(&self) -> bool {
        self.viewer == Some(true)
    }

    pub fn signer_for_epoch(&self, grant_epoch: i64) -> (&str, &str) {
        if let Some(ref h) = self.handed_over {
            if h.epoch == grant_epoch {
                return (&h.owner, &h.signing_key);
            }
        }
        (&self.owner, &self.signing_key)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum CasSaveResult {
    Saved,
    Conflict(Value),
}

fn default_editor_role() -> String {
    "editor".to_string()
}

fn default_list_offer_kind() -> String {
    "list".to_string()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ShareAction {
    Offers,
    ShareList {
        #[serde(default, rename = "listId")]
        list_id: String,
        #[serde(default)]
        email: String,
        #[serde(default = "default_editor_role")]
        role: String,
    },
    InviteList {
        #[serde(default, rename = "sharedId")]
        shared_id: String,
        #[serde(default)]
        email: String,
        #[serde(default = "default_editor_role")]
        role: String,
    },
    ListMembers {
        #[serde(default, rename = "sharedId")]
        shared_id: String,
    },
    RemoveListMember {
        #[serde(default, rename = "sharedId")]
        shared_id: String,
        #[serde(default, rename = "memberId")]
        member_id: String,
    },
    LeaveList {
        #[serde(default, rename = "sharedId")]
        shared_id: String,
    },
    UnshareList {
        #[serde(default, rename = "sharedId")]
        shared_id: String,
    },
    DeleteSharedList {
        #[serde(default, rename = "sharedId")]
        shared_id: String,
    },
    RequestHandover {
        #[serde(default, rename = "sharedId")]
        shared_id: String,
        #[serde(default, rename = "toUserId")]
        to_user_id: String,
    },
    WithdrawHandover {
        #[serde(default, rename = "sharedId")]
        shared_id: String,
    },
    AcceptOffer {
        #[serde(default = "default_list_offer_kind", rename = "offerKind")]
        offer_kind: String,
        #[serde(default, rename = "sharedId")]
        shared_id: String,
        #[serde(default, rename = "categoryId")]
        category_id: String,
        #[serde(default, rename = "sharedCategoryId")]
        shared_category_id: String,
        #[serde(default)]
        unnamed: bool,
    },
    DeclineOffer {
        #[serde(default = "default_list_offer_kind", rename = "offerKind")]
        offer_kind: String,
        #[serde(default, rename = "sharedId")]
        shared_id: String,
        #[serde(default, rename = "categoryId")]
        category_id: String,
        #[serde(default, rename = "sharedCategoryId")]
        shared_category_id: String,
    },
    BlockSender {
        #[serde(default, rename = "senderId")]
        sender_id: String,
    },
    UnblockSender {
        #[serde(default, rename = "senderId")]
        sender_id: String,
    },
    BlockedSenders,
    ShareCategory {
        #[serde(default, rename = "categoryId")]
        category_id: String,
        #[serde(default)]
        email: String,
    },
    InviteCategory {
        #[serde(default, rename = "sharedCategoryId", alias = "categoryId")]
        shared_category_id: String,
        #[serde(default)]
        email: String,
    },
    CategoryMembers {
        #[serde(default, rename = "sharedCategoryId", alias = "categoryId")]
        shared_category_id: String,
    },
    RemoveCategoryMember {
        #[serde(default, rename = "sharedCategoryId", alias = "categoryId")]
        shared_category_id: String,
        #[serde(default, rename = "memberId")]
        member_id: String,
    },
    LeaveCategory {
        #[serde(default, rename = "sharedCategoryId", alias = "categoryId")]
        shared_category_id: String,
    },
    UnshareCategory {
        #[serde(default, rename = "sharedCategoryId", alias = "categoryId")]
        shared_category_id: String,
    },
    DeleteSharedCategory {
        #[serde(default, rename = "sharedCategoryId", alias = "categoryId")]
        shared_category_id: String,
    },
    DeleteCategoryList {
        #[serde(default, rename = "sharedCategoryId")]
        shared_category_id: String,
        #[serde(default, rename = "sharedId")]
        shared_id: String,
    },
    ListLeftOut {
        #[serde(default, rename = "sharedId")]
        shared_id: String,
        #[serde(default, rename = "sharedCategoryId")]
        shared_category_id: String,
    },
    MoveListIntoCategory {
        #[serde(default, rename = "sharedId")]
        shared_id: String,
        #[serde(default, rename = "sharedCategoryId")]
        shared_category_id: String,
        #[serde(default)]
        index: Option<usize>,
    },
    MoveOutCategoryList {
        #[serde(default, rename = "sharedCategoryId", alias = "categoryId")]
        shared_category_id: String,
        #[serde(default, rename = "sharedId")]
        shared_id: String,
        #[serde(default, rename = "toCategoryId")]
        to_category_id: String,
        #[serde(default)]
        index: Option<usize>,
    },
    CategoryDeletedLists {
        #[serde(default, rename = "sharedCategoryId", alias = "categoryId")]
        shared_category_id: String,
    },
    RestoreCategoryList {
        #[serde(default, rename = "sharedCategoryId", alias = "categoryId")]
        shared_category_id: String,
        #[serde(default, rename = "sharedId")]
        shared_id: String,
    },
    PurgeCategoryList {
        #[serde(default, rename = "sharedCategoryId", alias = "categoryId")]
        shared_category_id: String,
        #[serde(default, rename = "sharedId")]
        shared_id: String,
    },
    AccountDeletePreflight,
}
