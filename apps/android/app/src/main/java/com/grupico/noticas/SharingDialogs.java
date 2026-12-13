package com.grupico.noticas;

import android.app.AlertDialog;
import android.content.Context;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

/**
 * Full E2EE shared-list and shared-category native dialogs:
 * share list/category, invite by email, accept/decline offers & handover requests,
 * view/remove members (with automatic key rotation), leave/unshare/delete-for-everyone,
 * and ownership handover requests.
 */
final class SharingDialogs {
    interface Host {
        ThemePalette palette();
        Typeface monoFont();
        String accountId();
        JSONObject currentBoard();
        void runShareAction(JSONObject action, Consumer<JSONObject> onResult);
        void refreshOffersCount();
    }

    private SharingDialogs() {}

    static void showOffersDialog(Context ctx, Host host) {
        LinearLayout box = paddedBox(ctx);
        TextView loading = mutedLabel(ctx, host.palette(), "Checking encrypted invites & requests…");
        box.addView(loading);
        ScrollView scroll = new ScrollView(ctx);
        scroll.addView(box);

        AlertDialog dialog = new AlertDialog.Builder(ctx)
                .setTitle("Sharing offers & requests")
                .setView(scroll)
                .setNegativeButton("Close", null)
                .create();
        UiStyle.showStyled(dialog, host.palette(), new UiStyle.Fonts(host.monoFont()));

        try {
            host.runShareAction(new JSONObject().put("type", "offers"), resp -> {
                box.removeAllViews();
                if (!resp.optBoolean("ok")) {
                    box.addView(errorLabel(ctx, host.palette(), resp.optString("error", "Could not load offers.")));
                    return;
                }
                JSONArray listOffers = resp.optJSONArray("listOffers");
                JSONArray catOffers = resp.optJSONArray("categoryOffers");
                JSONArray handoverOffers = resp.optJSONArray("handoverOffers");
                int total = (listOffers != null ? listOffers.length() : 0)
                        + (catOffers != null ? catOffers.length() : 0)
                        + (handoverOffers != null ? handoverOffers.length() : 0);
                if (total == 0) {
                    box.addView(mutedLabel(ctx, host.palette(), "No pending invites or ownership requests."));
                    return;
                }

                if (handoverOffers != null && handoverOffers.length() > 0) {
                    box.addView(sectionTitle(ctx, host, "Ownership handover requests"));
                    for (int i = 0; i < handoverOffers.length(); i++) {
                        JSONObject h = handoverOffers.optJSONObject(i);
                        if (h == null) continue;
                        String sid = h.optString("sharedId");
                        String name = h.optString("name", "Shared list");
                        String from = personDisplay(h.optString("fromName"), h.optString("from"));
                        box.addView(offerCard(ctx, host,
                                "Take over \"" + name + "\"",
                                "From " + (from.isEmpty() ? "current owner" : from),
                                "Take over", "Decline",
                                () -> acceptOrDecline(ctx, host, dialog, "accept_offer", "handover", sid, false),
                                () -> acceptOrDecline(ctx, host, dialog, "decline_offer", "handover", sid, false)));
                    }
                }

                if (listOffers != null && listOffers.length() > 0) {
                    box.addView(sectionTitle(ctx, host, "Shared list invites"));
                    for (int i = 0; i < listOffers.length(); i++) {
                        JSONObject o = listOffers.optJSONObject(i);
                        if (o == null) continue;
                        String sid = o.optString("sharedId");
                        boolean unnamed = o.optBoolean("unnamed", false);
                        boolean waiting = o.optBoolean("waiting", false);
                        String title = unnamed ? "Shared list" : o.optString("name", "Shared list");
                        String roleLabel = "viewer".equals(o.optString("role")) ? "View only" : "Can edit";
                        String from = personDisplay(o.optString("fromName"), o.optString("from"));
                        String sub = (unnamed ? "" : (o.optInt("count", 0) + " items · "))
                                + roleLabel
                                + (from.isEmpty() ? "" : (" · from " + from))
                                + (waiting ? " (waiting for owner)" : "");
                        box.addView(offerCard(ctx, host, title, sub,
                                waiting ? null : "Accept", "Decline",
                                () -> pickCategoryAndAcceptList(ctx, host, dialog, sid, unnamed),
                                () -> acceptOrDecline(ctx, host, dialog, "decline_offer", "list", sid, unnamed)));
                    }
                }

                if (catOffers != null && catOffers.length() > 0) {
                    box.addView(sectionTitle(ctx, host, "Shared category invites"));
                    for (int i = 0; i < catOffers.length(); i++) {
                        JSONObject o = catOffers.optJSONObject(i);
                        if (o == null) continue;
                        String cid = o.optString("categoryId");
                        boolean granted = o.optBoolean("granted", false);
                        boolean waiting = o.optBoolean("waiting", false);
                        String title = granted ? o.optString("name", "Shared category") : "Shared category";
                        String from = o.optString("from", "");
                        String sub = (granted ? (o.optInt("listCount", 0) + " lists") : "Pending key")
                                + (from.isEmpty() ? "" : (" · from " + from))
                                + (waiting ? " (waiting for owner)" : "");
                        box.addView(offerCard(ctx, host, title, sub,
                                waiting ? null : "Accept", "Decline",
                                () -> acceptOrDeclineCategory(ctx, host, dialog, "accept_offer", cid),
                                () -> acceptOrDeclineCategory(ctx, host, dialog, "decline_offer", cid)));
                    }
                }
            });
        } catch (JSONException ignored) {}
    }

    private static void pickCategoryAndAcceptList(
            Context ctx, Host host, AlertDialog parentDialog, String sharedId, boolean unnamed) {
        if (unnamed) {
            acceptOrDecline(ctx, host, parentDialog, "accept_offer", "list", sharedId, true);
            return;
        }
        JSONObject board = host.currentBoard();
        List<String> catIds = new ArrayList<>();
        List<String> catNames = new ArrayList<>();
        if (board != null) {
            JSONArray cats = board.optJSONArray("categories");
            if (cats != null) {
                for (int i = 0; i < cats.length(); i++) {
                    JSONObject c = cats.optJSONObject(i);
                    if (c == null || !c.optString("sharedCategoryId").isEmpty()) continue;
                    catIds.add(c.optString("id"));
                    catNames.add(c.optString("name", "Category"));
                }
            }
        }
        if (catIds.size() <= 1) {
            String target = catIds.isEmpty() ? "" : catIds.get(0);
            try {
                host.runShareAction(new JSONObject()
                        .put("type", "accept_offer")
                        .put("offerKind", "list")
                        .put("sharedId", sharedId)
                        .put("categoryId", target), resp -> {
                    if (resp.optBoolean("ok")) {
                        parentDialog.dismiss();
                        host.refreshOffersCount();
                        Toast.makeText(ctx, "Shared list added to board", Toast.LENGTH_SHORT).show();
                    } else {
                        Toast.makeText(ctx, resp.optString("error", "Could not accept"), Toast.LENGTH_LONG).show();
                    }
                });
            } catch (JSONException ignored) {}
            return;
        }
        new AlertDialog.Builder(ctx)
                .setTitle("Add shared list to category")
                .setItems(catNames.toArray(new String[0]), (d, which) -> {
                    try {
                        host.runShareAction(new JSONObject()
                                .put("type", "accept_offer")
                                .put("offerKind", "list")
                                .put("sharedId", sharedId)
                                .put("categoryId", catIds.get(which)), resp -> {
                            if (resp.optBoolean("ok")) {
                                parentDialog.dismiss();
                                host.refreshOffersCount();
                                Toast.makeText(ctx, "Shared list added to board", Toast.LENGTH_SHORT).show();
                            } else {
                                Toast.makeText(ctx, resp.optString("error", "Could not accept"), Toast.LENGTH_LONG).show();
                            }
                        });
                    } catch (JSONException ignored) {}
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    private static void acceptOrDecline(
            Context ctx, Host host, AlertDialog parentDialog, String type, String offerKind, String sharedId, boolean unnamed) {
        try {
            JSONObject act = new JSONObject()
                    .put("type", type)
                    .put("offerKind", offerKind)
                    .put("sharedId", sharedId)
                    .put("unnamed", unnamed);
            host.runShareAction(act, resp -> {
                if (resp.optBoolean("ok")) {
                    parentDialog.dismiss();
                    host.refreshOffersCount();
                    String msg = "decline_offer".equals(type) ? "Declined"
                            : "handover".equals(offerKind) ? "Ownership transferred"
                            : "Accepted";
                    Toast.makeText(ctx, msg, Toast.LENGTH_SHORT).show();
                } else {
                    Toast.makeText(ctx, resp.optString("error", "Action failed"), Toast.LENGTH_LONG).show();
                }
            });
        } catch (JSONException ignored) {}
    }

    private static void acceptOrDeclineCategory(
            Context ctx, Host host, AlertDialog parentDialog, String type, String categoryId) {
        try {
            JSONObject act = new JSONObject()
                    .put("type", type)
                    .put("offerKind", "category")
                    .put("categoryId", categoryId);
            host.runShareAction(act, resp -> {
                if (resp.optBoolean("ok")) {
                    parentDialog.dismiss();
                    host.refreshOffersCount();
                    Toast.makeText(ctx, "decline_offer".equals(type) ? "Declined" : "Shared category added", Toast.LENGTH_SHORT).show();
                } else {
                    Toast.makeText(ctx, resp.optString("error", "Action failed"), Toast.LENGTH_LONG).show();
                }
            });
        } catch (JSONException ignored) {}
    }

    static void showListSharingDialog(Context ctx, JSONObject listObj, Host host) {
        if (listObj == null) return;
        String listId = listObj.optString("id");
        String listName = listObj.optString("name", "List");
        String sharedId = listObj.optString("sharedId", "");
        JSONObject shared = listObj.optJSONObject("shared");
        String inCatId = shared != null ? shared.optString("category", "") : "";

        if (!inCatId.isEmpty()) {
            JSONObject catObj = findSharedCategoryObj(host.currentBoard(), inCatId);
            new AlertDialog.Builder(ctx)
                    .setTitle(listName)
                    .setMessage("This list is shared as part of its shared category.")
                    .setPositiveButton("Manage category sharing", (d, w) -> {
                        if (catObj != null) showCategorySharingDialog(ctx, catObj, host);
                    })
                    .setNegativeButton("Close", null)
                    .show();
            return;
        }

        if (sharedId.isEmpty()) {
            showInitialListShareDialog(ctx, listId, listName, host);
            return;
        }

        boolean isOwner = shared != null && host.accountId().equals(shared.optString("owner"));
        LinearLayout box = paddedBox(ctx);
        TextView loading = mutedLabel(ctx, host.palette(), "Loading members…");
        box.addView(loading);
        ScrollView scroll = new ScrollView(ctx);
        scroll.addView(box);

        AlertDialog dialog = new AlertDialog.Builder(ctx)
                .setTitle("Share: " + listName)
                .setView(scroll)
                .setNegativeButton("Done", null)
                .create();
        UiStyle.showStyled(dialog, host.palette(), new UiStyle.Fonts(host.monoFont()));

        try {
            host.runShareAction(new JSONObject().put("type", "list_members").put("sharedId", sharedId), resp -> {
                box.removeAllViews();
                if (!resp.optBoolean("ok")) {
                    box.addView(errorLabel(ctx, host.palette(), resp.optString("error", "Could not load sharing info.")));
                    return;
                }
                boolean owner = resp.optBoolean("isOwner", isOwner);
                if (!owner) {
                    String from = personDisplay(resp.optString("ownerName"), resp.optString("ownerEmail"));
                    String role = "viewer".equals(resp.optString("role")) ? "View only" : "Can edit";
                    box.addView(mutedLabel(ctx, host.palette(),
                            "Shared by " + (from.isEmpty() ? "another account" : from) + " · " + role));
                    Button leaveBtn = actionButton(ctx, host.palette(), "Leave shared list", true);
                    leaveBtn.setOnClickListener(v -> confirmAndRun(ctx, "Leave \"" + listName + "\"?",
                            "This list will be removed from your board. Others on it keep it.",
                            "Leave", () -> {
                                try {
                                    host.runShareAction(new JSONObject().put("type", "leave_list").put("sharedId", sharedId), r -> {
                                        if (r.optBoolean("ok")) {
                                            dialog.dismiss();
                                            Toast.makeText(ctx, "Left shared list", Toast.LENGTH_SHORT).show();
                                        } else {
                                            Toast.makeText(ctx, r.optString("error", "Could not leave"), Toast.LENGTH_LONG).show();
                                        }
                                    });
                                } catch (JSONException ignored) {}
                            }));
                    box.addView(leaveBtn);
                    return;
                }

                // Owner view: members list
                box.addView(sectionTitle(ctx, host, "People on this list"));
                JSONArray members = resp.optJSONArray("members");
                if (members == null || members.length() == 0) {
                    box.addView(mutedLabel(ctx, host.palette(), "Nobody else yet."));
                } else {
                    for (int i = 0; i < members.length(); i++) {
                        JSONObject m = members.optJSONObject(i);
                        if (m == null) continue;
                        String mid = m.optString("id");
                        String who = personDisplay(m.optString("name"), m.optString("email"));
                        String sub = m.optString("role", "editor") + " · " + m.optString("state", "");
                        box.addView(memberRow(ctx, host, who, sub, () -> confirmAndRun(ctx,
                                "Remove " + who + "?",
                                "Their access will be revoked and the list's encryption key will be rotated.",
                                "Remove", () -> {
                                    try {
                                        host.runShareAction(new JSONObject()
                                                .put("type", "remove_list_member")
                                                .put("sharedId", sharedId)
                                                .put("memberId", mid), r -> {
                                            if (r.optBoolean("ok")) {
                                                dialog.dismiss();
                                                Toast.makeText(ctx, "Removed & rotated key", Toast.LENGTH_SHORT).show();
                                            } else {
                                                Toast.makeText(ctx, r.optString("error", "Could not remove"), Toast.LENGTH_LONG).show();
                                            }
                                        });
                                    } catch (JSONException ignored) {}
                                })));
                    }
                }

                // Invite another person
                box.addView(sectionTitle(ctx, host, "Invite by email"));
                EditText emailInput = emailEditText(ctx);
                box.addView(emailInput);
                RadioGroup roleGroup = roleRadioGroup(ctx);
                box.addView(roleGroup);
                Button inviteBtn = actionButton(ctx, host.palette(), "Send invite", false);
                inviteBtn.setOnClickListener(v -> {
                    String email = emailInput.getText().toString().trim();
                    if (email.isEmpty()) return;
                    String role = roleGroup.getCheckedRadioButtonId() == 2 ? "viewer" : "editor";
                    inviteBtn.setEnabled(false);
                    try {
                        host.runShareAction(new JSONObject()
                                .put("type", "invite_list")
                                .put("sharedId", sharedId)
                                .put("email", email)
                                .put("role", role), r -> {
                            inviteBtn.setEnabled(true);
                            if (r.optBoolean("ok")) {
                                dialog.dismiss();
                                String st = r.optString("inviteStatus", "invited");
                                Toast.makeText(ctx, "pending".equals(st) ? "Invite saved (waiting for signup)" : "Invited " + email, Toast.LENGTH_SHORT).show();
                            } else {
                                Toast.makeText(ctx, r.optString("error", "Invite failed"), Toast.LENGTH_LONG).show();
                            }
                        });
                    } catch (JSONException ignored) {}
                });
                box.addView(inviteBtn);

                // Ownership handover section
                JSONObject handoverReq = resp.optJSONObject("handoverRequest");
                JSONArray heirs = resp.optJSONArray("heirs");
                if (handoverReq != null) {
                    box.addView(sectionTitle(ctx, host, "Ownership handover"));
                    String to = personDisplay(handoverReq.optString("toName"), handoverReq.optString("toEmail"));
                    box.addView(mutedLabel(ctx, host.palette(), "Waiting for " + to + " to accept ownership."));
                    Button cancelReq = actionButton(ctx, host.palette(), "Cancel handover request", false);
                    cancelReq.setOnClickListener(v -> {
                        try {
                            host.runShareAction(new JSONObject().put("type", "withdraw_handover").put("sharedId", sharedId), r -> {
                                if (r.optBoolean("ok")) {
                                    dialog.dismiss();
                                    Toast.makeText(ctx, "Handover request cancelled", Toast.LENGTH_SHORT).show();
                                } else {
                                    Toast.makeText(ctx, r.optString("error", "Failed"), Toast.LENGTH_LONG).show();
                                }
                            });
                        } catch (JSONException ignored) {}
                    });
                    box.addView(cancelReq);
                } else if (heirs != null && heirs.length() > 0) {
                    box.addView(sectionTitle(ctx, host, "Ownership handover"));
                    Button transferBtn = actionButton(ctx, host.palette(), "Transfer ownership…", false);
                    transferBtn.setOnClickListener(v -> {
                        String[] labels = new String[heirs.length()];
                        String[] ids = new String[heirs.length()];
                        for (int i = 0; i < heirs.length(); i++) {
                            JSONObject h = heirs.optJSONObject(i);
                            ids[i] = h.optString("id");
                            labels[i] = personDisplay(h.optString("name"), h.optString("email"));
                        }
                        new AlertDialog.Builder(ctx)
                                .setTitle("Ask someone to take over")
                                .setItems(labels, (d2, which) -> {
                                    try {
                                        host.runShareAction(new JSONObject()
                                                .put("type", "request_handover")
                                                .put("sharedId", sharedId)
                                                .put("toUserId", ids[which]), r -> {
                                            if (r.optBoolean("ok")) {
                                                dialog.dismiss();
                                                Toast.makeText(ctx, "Handover request sent to " + labels[which], Toast.LENGTH_SHORT).show();
                                            } else {
                                                Toast.makeText(ctx, r.optString("error", "Handover request failed"), Toast.LENGTH_LONG).show();
                                            }
                                        });
                                    } catch (JSONException ignored) {}
                                })
                                .setNegativeButton("Cancel", null)
                                .show();
                    });
                    box.addView(transferBtn);
                }

                // Owner stop sharing / delete for everyone
                box.addView(sectionTitle(ctx, host, "Stop sharing"));
                Button unshareBtn = actionButton(ctx, host.palette(), "Stop sharing (keep for me)", false);
                unshareBtn.setOnClickListener(v -> confirmAndRun(ctx,
                        "Stop sharing \"" + listName + "\"?",
                        "This list becomes your personal list again and is removed from everyone else.",
                        "Stop sharing", () -> {
                            try {
                                host.runShareAction(new JSONObject().put("type", "unshare_list").put("sharedId", sharedId), r -> {
                                    if (r.optBoolean("ok")) {
                                        dialog.dismiss();
                                        Toast.makeText(ctx, "List is now personal", Toast.LENGTH_SHORT).show();
                                    } else {
                                        Toast.makeText(ctx, r.optString("error", "Could not unshare"), Toast.LENGTH_LONG).show();
                                    }
                                });
                            } catch (JSONException ignored) {}
                        }));
                box.addView(unshareBtn);

                Button delBtn = actionButton(ctx, host.palette(), "Delete for everyone", true);
                delBtn.setOnClickListener(v -> confirmAndRun(ctx,
                        "Delete \"" + listName + "\" for everyone?",
                        "Everyone loses access; a copy stays in your Recently deleted.",
                        "Delete for everyone", () -> {
                            try {
                                host.runShareAction(new JSONObject().put("type", "delete_shared_list").put("sharedId", sharedId), r -> {
                                    if (r.optBoolean("ok")) {
                                        dialog.dismiss();
                                        Toast.makeText(ctx, "Deleted for everyone", Toast.LENGTH_SHORT).show();
                                    } else {
                                        Toast.makeText(ctx, r.optString("error", "Could not delete"), Toast.LENGTH_LONG).show();
                                    }
                                });
                            } catch (JSONException ignored) {}
                        }));
                box.addView(delBtn);
            });
        } catch (JSONException ignored) {}
    }

    private static void showInitialListShareDialog(Context ctx, String listId, String listName, Host host) {
        LinearLayout box = paddedBox(ctx);
        box.addView(mutedLabel(ctx, host.palette(),
                "End-to-end encrypted sharing. Enter the email of someone to invite:"));
        EditText emailInput = emailEditText(ctx);
        box.addView(emailInput);
        RadioGroup roleGroup = roleRadioGroup(ctx);
        box.addView(roleGroup);

        new AlertDialog.Builder(ctx)
                .setTitle("Share \"" + listName + "\"")
                .setView(box)
                .setPositiveButton("Share & Invite", (d, w) -> {
                    String email = emailInput.getText().toString().trim();
                    String role = roleGroup.getCheckedRadioButtonId() == 2 ? "viewer" : "editor";
                    try {
                        host.runShareAction(new JSONObject()
                                .put("type", "share_list")
                                .put("listId", listId)
                                .put("email", email)
                                .put("role", role), r -> {
                            if (r.optBoolean("ok")) {
                                Toast.makeText(ctx, "List shared", Toast.LENGTH_SHORT).show();
                            } else {
                                Toast.makeText(ctx, r.optString("error", "Could not share list"), Toast.LENGTH_LONG).show();
                            }
                        });
                    } catch (JSONException ignored) {}
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    static void showCategorySharingDialog(Context ctx, JSONObject catObj, Host host) {
        if (catObj == null) return;
        String catId = catObj.optString("id");
        String catName = catObj.optString("name", "Category");
        String sharedCatId = catObj.optString("sharedCategoryId", "");
        JSONObject sharedCat = catObj.optJSONObject("sharedCategory");

        if (sharedCatId.isEmpty()) {
            LinearLayout box = paddedBox(ctx);
            box.addView(mutedLabel(ctx, host.palette(),
                    "Share this entire category and its lists with end-to-end encryption. Everyone invited can add and edit lists in it."));
            EditText emailInput = emailEditText(ctx);
            box.addView(emailInput);
            new AlertDialog.Builder(ctx)
                    .setTitle("Share category \"" + catName + "\"")
                    .setView(box)
                    .setPositiveButton("Share category", (d, w) -> {
                        String email = emailInput.getText().toString().trim();
                        try {
                            host.runShareAction(new JSONObject()
                                    .put("type", "share_category")
                                    .put("categoryId", catId)
                                    .put("email", email), r -> {
                                if (r.optBoolean("ok")) {
                                    Toast.makeText(ctx, "Category shared", Toast.LENGTH_SHORT).show();
                                } else {
                                    Toast.makeText(ctx, r.optString("error", "Could not share category"), Toast.LENGTH_LONG).show();
                                }
                            });
                        } catch (JSONException ignored) {}
                    })
                    .setNegativeButton("Cancel", null)
                    .show();
            return;
        }

        boolean isOwner = sharedCat != null && host.accountId().equals(sharedCat.optString("owner"));
        LinearLayout box = paddedBox(ctx);
        box.addView(mutedLabel(ctx, host.palette(), "Loading category members…"));
        ScrollView scroll = new ScrollView(ctx);
        scroll.addView(box);

        AlertDialog dialog = new AlertDialog.Builder(ctx)
                .setTitle("Shared category: " + catName)
                .setView(scroll)
                .setNegativeButton("Done", null)
                .create();
        UiStyle.showStyled(dialog, host.palette(), new UiStyle.Fonts(host.monoFont()));

        try {
            host.runShareAction(new JSONObject()
                    .put("type", "category_members")
                    .put("sharedCategoryId", sharedCatId), resp -> {
                box.removeAllViews();
                if (!resp.optBoolean("ok")) {
                    box.addView(errorLabel(ctx, host.palette(), resp.optString("error", "Could not load members.")));
                    return;
                }
                boolean owner = resp.optBoolean("isOwner", isOwner);
                if (!owner) {
                    String from = personDisplay(resp.optString("ownerName"), resp.optString("ownerEmail"));
                    box.addView(mutedLabel(ctx, host.palette(),
                            "Shared by " + (from.isEmpty() ? "another account" : from)));
                    Button leaveBtn = actionButton(ctx, host.palette(), "Leave shared category", true);
                    leaveBtn.setOnClickListener(v -> confirmAndRun(ctx,
                            "Leave \"" + catName + "\"?",
                            "This category and its lists will be removed from your board.",
                            "Leave", () -> {
                                try {
                                    host.runShareAction(new JSONObject()
                                            .put("type", "leave_category")
                                            .put("sharedCategoryId", sharedCatId), r -> {
                                        if (r.optBoolean("ok")) {
                                            dialog.dismiss();
                                            Toast.makeText(ctx, "Left shared category", Toast.LENGTH_SHORT).show();
                                        } else {
                                            Toast.makeText(ctx, r.optString("error", "Could not leave"), Toast.LENGTH_LONG).show();
                                        }
                                    });
                                } catch (JSONException ignored) {}
                            }));
                    box.addView(leaveBtn);
                    return;
                }

                box.addView(sectionTitle(ctx, host, "People in this category"));
                JSONArray members = resp.optJSONArray("members");
                if (members == null || members.length() == 0) {
                    box.addView(mutedLabel(ctx, host.palette(), "Nobody else yet."));
                } else {
                    for (int i = 0; i < members.length(); i++) {
                        JSONObject m = members.optJSONObject(i);
                        if (m == null) continue;
                        String mid = m.optString("id");
                        String who = personDisplay(m.optString("name"), m.optString("email"));
                        String sub = m.optString("state", "");
                        box.addView(memberRow(ctx, host, who, sub, () -> confirmAndRun(ctx,
                                "Remove " + who + "?",
                                "Their access will be revoked and all category & list keys will rotate.",
                                "Remove", () -> {
                                    try {
                                        host.runShareAction(new JSONObject()
                                                .put("type", "remove_category_member")
                                                .put("sharedCategoryId", sharedCatId)
                                                .put("memberId", mid), r -> {
                                            if (r.optBoolean("ok")) {
                                                dialog.dismiss();
                                                Toast.makeText(ctx, "Removed & rotated keys", Toast.LENGTH_SHORT).show();
                                            } else {
                                                Toast.makeText(ctx, r.optString("error", "Could not remove"), Toast.LENGTH_LONG).show();
                                            }
                                        });
                                    } catch (JSONException ignored) {}
                                })));
                    }
                }

                box.addView(sectionTitle(ctx, host, "Invite by email"));
                EditText emailInput = emailEditText(ctx);
                box.addView(emailInput);
                Button inviteBtn = actionButton(ctx, host.palette(), "Send invite", false);
                inviteBtn.setOnClickListener(v -> {
                    String email = emailInput.getText().toString().trim();
                    if (email.isEmpty()) return;
                    inviteBtn.setEnabled(false);
                    try {
                        host.runShareAction(new JSONObject()
                                .put("type", "invite_category")
                                .put("sharedCategoryId", sharedCatId)
                                .put("email", email), r -> {
                            inviteBtn.setEnabled(true);
                            if (r.optBoolean("ok")) {
                                dialog.dismiss();
                                Toast.makeText(ctx, "Invited " + email, Toast.LENGTH_SHORT).show();
                            } else {
                                Toast.makeText(ctx, r.optString("error", "Invite failed"), Toast.LENGTH_LONG).show();
                            }
                        });
                    } catch (JSONException ignored) {}
                });
                box.addView(inviteBtn);

                box.addView(sectionTitle(ctx, host, "Stop sharing"));
                Button unshareBtn = actionButton(ctx, host.palette(), "Stop sharing (keep for me)", false);
                unshareBtn.setOnClickListener(v -> confirmAndRun(ctx,
                        "Stop sharing \"" + catName + "\"?",
                        "This category and all its lists become personal again.",
                        "Stop sharing", () -> {
                            try {
                                host.runShareAction(new JSONObject()
                                        .put("type", "unshare_category")
                                        .put("sharedCategoryId", sharedCatId), r -> {
                                    if (r.optBoolean("ok")) {
                                        dialog.dismiss();
                                        Toast.makeText(ctx, "Category is now personal", Toast.LENGTH_SHORT).show();
                                    } else {
                                        Toast.makeText(ctx, r.optString("error", "Could not unshare"), Toast.LENGTH_LONG).show();
                                    }
                                });
                            } catch (JSONException ignored) {}
                        }));
                box.addView(unshareBtn);

                Button delBtn = actionButton(ctx, host.palette(), "Delete category for everyone", true);
                delBtn.setOnClickListener(v -> confirmAndRun(ctx,
                        "Delete \"" + catName + "\" for everyone?",
                        "Everyone loses access; a copy stays in your Recently deleted.",
                        "Delete for everyone", () -> {
                            try {
                                host.runShareAction(new JSONObject()
                                        .put("type", "delete_shared_category")
                                        .put("sharedCategoryId", sharedCatId), r -> {
                                    if (r.optBoolean("ok")) {
                                        dialog.dismiss();
                                        Toast.makeText(ctx, "Deleted category for everyone", Toast.LENGTH_SHORT).show();
                                    } else {
                                        Toast.makeText(ctx, r.optString("error", "Could not delete"), Toast.LENGTH_LONG).show();
                                    }
                                });
                            } catch (JSONException ignored) {}
                        }));
                box.addView(delBtn);
            });
        } catch (JSONException ignored) {}
    }

    private static JSONObject findSharedCategoryObj(JSONObject board, String sharedCatId) {
        if (board == null) return null;
        JSONArray cats = board.optJSONArray("categories");
        if (cats == null) return null;
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            if (c != null && sharedCatId.equals(c.optString("sharedCategoryId"))) return c;
        }
        return null;
    }

    private static String personDisplay(String name, String email) {
        String n = name != null ? name.trim() : "";
        String e = email != null ? email.trim() : "";
        if (!n.isEmpty() && !e.isEmpty()) return n + " (" + e + ")";
        return !n.isEmpty() ? n : e;
    }

    private static void confirmAndRun(Context ctx, String title, String msg, String okLabel, Runnable action) {
        new AlertDialog.Builder(ctx)
                .setTitle(title)
                .setMessage(msg)
                .setPositiveButton(okLabel, (d, w) -> action.run())
                .setNegativeButton("Cancel", null)
                .show();
    }

    private static LinearLayout offerCard(
            Context ctx, Host host, String title, String subtitle,
            String acceptLabel, String declineLabel, Runnable onAccept, Runnable onDecline) {
        int dp = Math.round(ctx.getResources().getDisplayMetrics().density);
        ThemePalette p = host.palette();
        LinearLayout card = new LinearLayout(ctx);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(12 * dp, 10 * dp, 12 * dp, 10 * dp);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(p.card);
        bg.setCornerRadius(0f);
        bg.setStroke(dp, p.muted & 0x33FFFFFF);
        card.setBackground(bg);

        TextView tvTitle = new TextView(ctx);
        tvTitle.setText(title);
        tvTitle.setTypeface(host.monoFont(), Typeface.BOLD);
        tvTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        tvTitle.setTextColor(p.foreground);
        card.addView(tvTitle);

        TextView tvSub = new TextView(ctx);
        tvSub.setText(subtitle);
        tvSub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        tvSub.setTextColor(p.muted);
        tvSub.setPadding(0, 2 * dp, 0, 8 * dp);
        card.addView(tvSub);

        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        if (acceptLabel != null) {
            Button accept = actionButton(ctx, p, acceptLabel, false);
            accept.setOnClickListener(v -> onAccept.run());
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            lp.rightMargin = 8 * dp;
            row.addView(accept, lp);
        }
        Button decline = actionButton(ctx, p, declineLabel, true);
        decline.setOnClickListener(v -> onDecline.run());
        row.addView(decline, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        card.addView(row);

        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.bottomMargin = 10 * dp;
        card.setLayoutParams(clp);
        return card;
    }

    private static LinearLayout memberRow(Context ctx, Host host, String who, String status, Runnable onRemove) {
        int dp = Math.round(ctx.getResources().getDisplayMetrics().density);
        ThemePalette p = host.palette();
        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(0, 6 * dp, 0, 6 * dp);

        LinearLayout col = new LinearLayout(ctx);
        col.setOrientation(LinearLayout.VERTICAL);
        TextView name = new TextView(ctx);
        name.setText(who);
        name.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        name.setTextColor(p.foreground);
        col.addView(name);

        TextView st = new TextView(ctx);
        st.setText(status);
        st.setTypeface(host.monoFont());
        st.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        st.setTextColor(p.muted);
        col.addView(st);
        row.addView(col, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        TextView rm = new TextView(ctx);
        rm.setText("Remove");
        rm.setTypeface(host.monoFont(), Typeface.BOLD);
        rm.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        rm.setTextColor(p.danger);
        rm.setPadding(10 * dp, 6 * dp, 4 * dp, 6 * dp);
        rm.setOnClickListener(v -> onRemove.run());
        row.addView(rm);
        return row;
    }

    private static EditText emailEditText(Context ctx) {
        EditText et = new EditText(ctx);
        et.setHint("person@example.com");
        et.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        et.setSingleLine(true);
        return et;
    }

    private static RadioGroup roleRadioGroup(Context ctx) {
        RadioGroup rg = new RadioGroup(ctx);
        rg.setOrientation(LinearLayout.HORIZONTAL);
        RadioButton editor = new RadioButton(ctx);
        editor.setId(1);
        editor.setText("Can edit");
        editor.setChecked(true);
        RadioButton viewer = new RadioButton(ctx);
        viewer.setId(2);
        viewer.setText("View only");
        rg.addView(editor);
        rg.addView(viewer);
        return rg;
    }

    private static TextView sectionTitle(Context ctx, Host host, String text) {
        int dp = Math.round(ctx.getResources().getDisplayMetrics().density);
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTypeface(host.monoFont(), Typeface.BOLD);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        tv.setTextColor(host.palette().accentText);
        tv.setPadding(0, 12 * dp, 0, 4 * dp);
        return tv;
    }

    private static TextView mutedLabel(Context ctx, ThemePalette p, String text) {
        int dp = Math.round(ctx.getResources().getDisplayMetrics().density);
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tv.setTextColor(p.muted);
        tv.setPadding(0, 4 * dp, 0, 6 * dp);
        return tv;
    }

    private static TextView errorLabel(Context ctx, ThemePalette p, String text) {
        int dp = Math.round(ctx.getResources().getDisplayMetrics().density);
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tv.setTextColor(p.danger);
        tv.setPadding(0, 4 * dp, 0, 6 * dp);
        return tv;
    }

    private static Button actionButton(Context ctx, ThemePalette p, String label, boolean danger) {
        int dp = Math.round(ctx.getResources().getDisplayMetrics().density);
        Button btn = new Button(ctx);
        btn.setText(label);
        btn.setAllCaps(false);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        btn.setTextColor(danger ? 0xFFffffff : (p.dark ? 0xFF0a0b0c : 0xFFffffff));
        GradientDrawable bg = new GradientDrawable();
        bg.setCornerRadius(0f);
        bg.setColor(danger ? p.danger : p.accent);
        btn.setBackground(bg);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = 6 * dp;
        btn.setLayoutParams(lp);
        return btn;
    }

    private static LinearLayout paddedBox(Context ctx) {
        int dp = Math.round(ctx.getResources().getDisplayMetrics().density);
        LinearLayout ll = new LinearLayout(ctx);
        ll.setOrientation(LinearLayout.VERTICAL);
        ll.setPadding(20 * dp, 12 * dp, 20 * dp, 12 * dp);
        return ll;
    }
}
