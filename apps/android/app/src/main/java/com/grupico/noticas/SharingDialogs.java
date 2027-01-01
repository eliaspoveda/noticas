package com.grupico.noticas;

import android.app.AlertDialog;
import android.app.Dialog;
import android.content.Context;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.AdapterView;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.text.DateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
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
        String accountName();
        /** A line in the board's toast stack. */
        void notice(String message);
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
                if (!dialog.isShowing()) return;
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
                    if (c == null || !c.optString("sharedCategoryId").isEmpty() || ArchivedCategories.isArchived(c)) continue;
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
                        host.notice("Shared list added to board.");
                    } else {
                        host.notice(resp.optString("error", "Could not accept."));
                    }
                });
            } catch (JSONException ignored) {}
            return;
        }
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = new UiStyle.Fonts(host.monoFont());
        UiStyle.CompactDialog cd = new UiStyle.CompactDialog(ctx, p);
        Dialog pickDlg = cd.dialog;
        LinearLayout box = cd.root;

        TextView heading = new TextView(ctx);
        heading.setText("Add shared list to category");
        heading.setTypeface(fonts.bold);
        heading.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        heading.setTextColor(p.foreground);
        heading.setPadding(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 12));
        box.addView(heading);

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout listCol = new LinearLayout(ctx);
        listCol.setOrientation(LinearLayout.VERTICAL);
        for (int i = 0; i < catNames.size(); i++) {
            final int which = i;
            if (i > 0) listCol.addView(UiStyle.lineView(ctx, p.selection));
            TextView item = new TextView(ctx);
            item.setText(catNames.get(i));
            item.setTypeface(fonts.regular);
            item.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            item.setTextColor(p.foreground);
            item.setGravity(Gravity.CENTER_VERTICAL);
            item.setMinHeight(UiStyle.dp(ctx, 48));
            item.setPadding(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 8));
            item.setBackground(UiStyle.pressedControl(ctx, p));
            item.setOnClickListener(v -> {
                pickDlg.dismiss();
                try {
                    host.runShareAction(new JSONObject()
                            .put("type", "accept_offer")
                            .put("offerKind", "list")
                            .put("sharedId", sharedId)
                            .put("categoryId", catIds.get(which)), resp -> {
                        if (resp.optBoolean("ok")) {
                            parentDialog.dismiss();
                            host.refreshOffersCount();
                            host.notice("Shared list added to board.");
                        } else {
                            host.notice(resp.optString("error", "Could not accept."));
                        }
                    });
                } catch (JSONException ignored) {}
            });
            listCol.addView(item, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        }
        scroll.addView(listCol);
        box.addView(scroll, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        box.addView(UiStyle.lineView(ctx, p.selection));
        LinearLayout actions = new LinearLayout(ctx);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        actions.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
        actions.setPadding(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 12));
        Button cancel = new Button(ctx);
        cancel.setText("Cancel");
        UiStyle.styleTextButton(cancel, ctx, p, p.foreground, fonts);
        cancel.setBackground(UiStyle.pressedControl(ctx, p));
        cancel.setMinHeight(UiStyle.dp(ctx, 44));
        cancel.setMinimumHeight(UiStyle.dp(ctx, 44));
        cancel.setOnClickListener(v -> pickDlg.dismiss());
        actions.addView(cancel);
        box.addView(actions);
        cd.show(350, 24);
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
                    if (parentDialog.isShowing()) parentDialog.dismiss();
                    host.refreshOffersCount();
                    String answer = resp.optString("answer", "");
                    String msg = "decline_offer".equals(type) ? "Declined."
                            : "handover".equals(offerKind)
                            ? ("waiting".equals(answer) ? "Accepted. Waiting for the owner’s device to finish the handover."
                                    : "Ownership transferred.")
                            : "Accepted.";
                    host.notice(msg);
                } else {
                    host.notice(resp.optString("error", "Action failed."));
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
                    if (parentDialog.isShowing()) parentDialog.dismiss();
                    host.refreshOffersCount();
                    String answer = resp.optString("answer", "");
                    String msg = "decline_offer".equals(type) ? "Declined."
                            : "early".equals(answer) ? "Accepted. The category will appear once the owner’s device finishes sharing it."
                            : "Shared category added.";
                    host.notice(msg);
                } else {
                    host.notice(resp.optString("error", "Action failed."));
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
            UiStyle.showConfirmDialog(ctx, host.palette(), new UiStyle.Fonts(host.monoFont()),
                    listName, "This list is shared as part of its shared category.",
                    "Close", "Manage category sharing", false, () -> {
                        if (catObj != null) showCategorySharingDialog(ctx, catObj, host);
                    });
            return;
        }

        boolean isOwner = sharedId.isEmpty() || (shared != null && host.accountId().equals(shared.optString("owner")));
        Runnable onLeave = !sharedId.isEmpty() && !isOwner ? () -> SharedListDelete.leave(ctx, host, listName, sharedId) : null;
        ShareListDialog.show(ctx, host, listId, listName, sharedId, isOwner, listHasRepeatingReminder(listObj), onLeave);
    }

    static void showCategorySharingDialog(Context ctx, JSONObject catObj, Host host) {
        if (catObj == null) return;
        String sharedCatId = catObj.optString("sharedCategoryId", "");
        JSONObject sc = catObj.optJSONObject("sharedCategory");
        boolean owner = sharedCatId.isEmpty() || (sc != null && host.accountId().equals(sc.optString("owner")));
        Runnable onLeave = !sharedCatId.isEmpty() && !owner ? () -> showSharedCategoryDeleteDialog(ctx, catObj, host, null) : null;
        ShareListDialog.showCategory(ctx, host, catObj.optString("id"), catObj.optString("name", "Category"),
                sharedCatId, owner, hasRepeatingReminder(catObj), onLeave);
    }

    private static boolean listHasRepeatingReminder(JSONObject list) {
        JSONArray tasks = list == null ? null : list.optJSONArray("tasks");
        if (tasks == null) return false;
        for (int j = 0; j < tasks.length(); j++) {
            JSONObject task = tasks.optJSONObject(j);
            if (task == null || task.optBoolean("done")) continue;
            JSONObject reminder = task.optJSONObject("reminder");
            if (reminder != null && reminder.optJSONObject("repeat") != null) return true;
        }
        return false;
    }

    private static boolean hasRepeatingReminder(JSONObject catObj) {
        JSONArray lists = catObj.optJSONArray("lists");
        if (lists == null) return false;
        for (int i = 0; i < lists.length(); i++) {
            if (listHasRepeatingReminder(lists.optJSONObject(i))) return true;
        }
        return false;
    }

    /** Shows recently deleted lists in a shared category (matching web categoryDeletedHTML / showCategoryDeleted). */
    static void showCategoryDeletedListsDialog(Context ctx, JSONObject catObj, Host host) {
        if (catObj == null) return;
        String scId = catObj.optString("sharedCategoryId", "");
        if (scId.isEmpty()) return;
        String catName = catObj.optString("name", "Category");
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = new UiStyle.Fonts(host.monoFont());

        UiStyle.CompactDialog cd = new UiStyle.CompactDialog(ctx, p);
        Dialog dlg = cd.dialog;
        LinearLayout panel = cd.root;
        panel.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 16));

        TextView titleTv = new TextView(ctx);
        titleTv.setText("Recently deleted in “" + catName + "”");
        titleTv.setTypeface(fonts.bold);
        titleTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        titleTv.setTextColor(p.foreground);
        panel.addView(titleTv);

        TextView subTv = new TextView(ctx);
        subTv.setText("Lists deleted in this shared category can be restored for 30 days by anyone in it.");
        subTv.setTypeface(fonts.regular);
        subTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        subTv.setLineSpacing(0, 1.3f);
        subTv.setTextColor(p.muted);
        subTv.setPadding(0, UiStyle.dp(ctx, 6), 0, UiStyle.dp(ctx, 12));
        panel.addView(subTv);

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout listCol = new LinearLayout(ctx);
        listCol.setOrientation(LinearLayout.VERTICAL);
        scroll.addView(listCol);
        panel.addView(scroll, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        TextView errTv = new TextView(ctx);
        errTv.setTypeface(fonts.regular);
        errTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        errTv.setTextColor(p.danger);
        errTv.setPadding(0, UiStyle.dp(ctx, 8), 0, 0);
        errTv.setVisibility(View.GONE);
        panel.addView(errTv);

        LinearLayout footer = new LinearLayout(ctx);
        footer.setOrientation(LinearLayout.HORIZONTAL);
        footer.setGravity(Gravity.END);
        footer.setPadding(0, UiStyle.dp(ctx, 14), 0, 0);
        Button closeBtn = new Button(ctx);
        closeBtn.setText("Close");
        UiStyle.stylePrimaryButton(closeBtn, ctx, p, fonts);
        closeBtn.setOnClickListener(v -> dlg.dismiss());
        footer.addView(closeBtn);
        panel.addView(footer);

        final Runnable[] load = new Runnable[1];
        load[0] = () -> {
            listCol.removeAllViews();
            errTv.setVisibility(View.GONE);
            listCol.addView(mutedLabel(ctx, p, "Loading deleted lists…"));
            try {
                host.runShareAction(new JSONObject()
                        .put("type", "category_deleted_lists")
                        .put("sharedCategoryId", scId), resp -> {
                    if (!dlg.isShowing()) return;
                    listCol.removeAllViews();
                    if (!resp.optBoolean("ok")) {
                        errTv.setText(resp.optString("error", "Couldn’t load deleted lists."));
                        errTv.setVisibility(View.VISIBLE);
                        return;
                    }
                    boolean isOwner = resp.optBoolean("isOwner", false);
                    JSONArray lists = resp.optJSONArray("lists");
                    if (lists == null || lists.length() == 0) {
                        listCol.addView(mutedLabel(ctx, p, "No recently deleted lists."));
                        return;
                    }
                    DateFormat df = DateFormat.getDateInstance(DateFormat.MEDIUM);
                    for (int i = 0; i < lists.length(); i++) {
                        JSONObject item = lists.optJSONObject(i);
                        if (item == null) continue;
                        String lid = item.optString("id");
                        String lname = item.optString("name", "List");
                        long deletedMs = item.optLong("deleted", 0L);

                        LinearLayout row = new LinearLayout(ctx);
                        row.setOrientation(LinearLayout.VERTICAL);
                        row.setBackground(UiStyle.controlBox(ctx, p, p.card, p.line, 1f));
                        row.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 10));

                        TextView nameTv = new TextView(ctx);
                        nameTv.setText(lname);
                        nameTv.setTypeface(fonts.semiBold);
                        nameTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
                        nameTv.setTextColor(p.foreground);
                        row.addView(nameTv);

                        if (deletedMs > 0) {
                            TextView dateTv = new TextView(ctx);
                            dateTv.setText("Deleted " + df.format(new Date(deletedMs)));
                            dateTv.setTypeface(fonts.regular);
                            dateTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
                            dateTv.setTextColor(p.muted);
                            dateTv.setPadding(0, UiStyle.dp(ctx, 2), 0, UiStyle.dp(ctx, 8));
                            row.addView(dateTv);
                        }

                        LinearLayout btns = new LinearLayout(ctx);
                        btns.setOrientation(LinearLayout.HORIZONTAL);
                        Button restoreBtn = new Button(ctx);
                        restoreBtn.setText("Restore");
                        UiStyle.styleSecondaryButton(restoreBtn, ctx, p, fonts);
                        final Button[] purgeRef = {null};
                        restoreBtn.setOnClickListener(v -> {
                            restoreBtn.setEnabled(false);
                            if (purgeRef[0] != null) purgeRef[0].setEnabled(false);
                            try {
                                host.runShareAction(new JSONObject()
                                        .put("type", "restore_category_list")
                                        .put("sharedCategoryId", scId)
                                        .put("sharedId", lid), r -> {
                                    if (!dlg.isShowing()) return;
                                    if (!r.optBoolean("ok")) {
                                        restoreBtn.setEnabled(true);
                                        if (purgeRef[0] != null) purgeRef[0].setEnabled(true);
                                        errTv.setText(r.optString("error", "Couldn’t restore list."));
                                        errTv.setVisibility(View.VISIBLE);
                                        return;
                                    }
                                    host.notice("“" + lname + "” restored.");
                                    load[0].run();
                                });
                            } catch (JSONException ignored) {}
                        });
                        btns.addView(restoreBtn);

                        if (isOwner) {
                            Button purgeBtn = new Button(ctx);
                            purgeRef[0] = purgeBtn;
                            purgeBtn.setText("Delete forever");
                            UiStyle.styleTextButton(purgeBtn, ctx, p, p.danger, fonts);
                            purgeBtn.setOnClickListener(v -> UiStyle.showConfirmDialog(
                                    ctx, p, fonts,
                                    "Delete “" + lname + "” forever?",
                                    "“" + lname + "” and its images will be permanently removed for everyone in “" + catName + "”. This can’t be undone.",
                                    "Cancel", "Delete forever", true, () -> {
                                        if (!purgeBtn.isEnabled()) return;
                                        purgeBtn.setEnabled(false);
                                        restoreBtn.setEnabled(false);
                                        try {
                                            host.runShareAction(new JSONObject()
                                                    .put("type", "purge_category_list")
                                                    .put("sharedCategoryId", scId)
                                                    .put("sharedId", lid), r -> {
                                                if (!dlg.isShowing()) return;
                                                if (!r.optBoolean("ok")) {
                                                    purgeBtn.setEnabled(true);
                                                    restoreBtn.setEnabled(true);
                                                    errTv.setText(r.optString("error", "Couldn’t delete list."));
                                                    errTv.setVisibility(View.VISIBLE);
                                                    return;
                                                }
                                                host.notice("“" + lname + "” deleted forever.");
                                                load[0].run();
                                            });
                                        } catch (JSONException ignored) {}
                                    }));
                            LinearLayout.LayoutParams plp = new LinearLayout.LayoutParams(
                                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                            plp.leftMargin = UiStyle.dp(ctx, 8);
                            btns.addView(purgeBtn, plp);
                        }

                        row.addView(btns);
                        LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                        rlp.bottomMargin = UiStyle.dp(ctx, 8);
                        listCol.addView(row, rlp);
                    }
                });
            } catch (JSONException ignored) {}
        };

        cd.show(380, 24);
        load[0].run();
    }

    /** Deletes or leaves a shared category (matching web categoryLeaveHTML / confirmLeaveCategory). */
    static void showSharedCategoryDeleteDialog(Context ctx, JSONObject catObj, Host host, Runnable onDone) {
        if (catObj == null) return;
        String scId = catObj.optString("sharedCategoryId", "");
        String catName = catObj.optString("name", "Category");
        JSONObject sc = catObj.optJSONObject("sharedCategory");
        boolean isOwner = sc != null && host.accountId().equals(sc.optString("owner"));
        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = new UiStyle.Fonts(host.monoFont());

        String title = isOwner ? "Delete “" + catName + "” for everyone?" : "Leave “" + catName + "”?";
        String msg = isOwner
                ? "“" + catName + "” and every list in it will be gone for everyone it is shared with, and they keep no copy. For 30 days you can restore it from Recently deleted, as a category of your own."
                : "“" + catName + "” and its lists will go from your board. Everyone else still has them, and you can come back only if you are invited again.";
        String actionLabel = isOwner ? "Delete for everyone" : "Leave category";

        UiStyle.showConfirmDialog(ctx, p, fonts, title, msg, "Cancel", actionLabel, true, () -> {
            try {
                if (onDone != null) onDone.run();
                host.runShareAction(new JSONObject()
                        .put("type", isOwner ? "delete_shared_category" : "leave_category")
                        .put("sharedCategoryId", scId), r -> {
                    if (!r.optBoolean("ok")) {
                        host.notice(r.optString("error", "Couldn’t delete category."));
                        return;
                    }
                    host.notice(isOwner
                            ? "Category deleted for everyone. You can restore it from Recently deleted."
                            : "You left the category. Everyone else still has it.");
                });
            } catch (JSONException ignored) {}
        });
    }

    /**
     * Orchestrated deletion of a personal category that contains shared lists
     * (matching web packages/board/src/category-delete.js + app.js confirmDeleteSharedCategory).
     */
    static void showCategoryDeleteSharedDialog(
            Context ctx, JSONObject catObj, Host host,
            Consumer<JSONObject> dispatchAction, Runnable onDone) {
        if (catObj == null) return;
        String catId = catObj.optString("id");
        String catName = catObj.optString("name", "Category");
        JSONArray allLists = catObj.optJSONArray("lists");
        if (allLists == null) return;

        List<JSONObject> sharedLists = new ArrayList<>();
        int ownListCount = 0;
        for (int i = 0; i < allLists.length(); i++) {
            JSONObject l = allLists.optJSONObject(i);
            if (l == null) continue;
            if (!l.optString("sharedId").isEmpty()) sharedLists.add(l);
            else ownListCount++;
        }
        if (sharedLists.isEmpty()) return;

        // Eligible move-target categories: other non-shared, non-archived categories
        List<JSONObject> targets = new ArrayList<>();
        JSONObject board = host.currentBoard();
        JSONArray allCats = board != null ? board.optJSONArray("categories") : null;
        int selfIdx = -1;
        if (allCats != null) {
            for (int i = 0; i < allCats.length(); i++) {
                JSONObject c = allCats.optJSONObject(i);
                if (c != null && catId.equals(c.optString("id"))) selfIdx = i;
            }
            for (int i = 0; i < allCats.length(); i++) {
                JSONObject c = allCats.optJSONObject(i);
                if (c == null || catId.equals(c.optString("id"))) continue;
                if (!c.optString("sharedCategoryId").isEmpty() || ArchivedCategories.isArchived(c)) continue;
                targets.add(c);
            }
        }
        // Default target: next non-shared category after self, else previous (matching category-delete.js)
        JSONObject defaultTarget = null;
        if (allCats != null && !targets.isEmpty()) {
            for (int i = selfIdx + 1; i < allCats.length(); i++) {
                JSONObject c = allCats.optJSONObject(i);
                if (targets.contains(c)) { defaultTarget = c; break; }
            }
            if (defaultTarget == null) defaultTarget = targets.get(targets.size() - 1);
        }

        ThemePalette p = host.palette();
        UiStyle.Fonts fonts = new UiStyle.Fonts(host.monoFont());
        String myId = host.accountId();

        UiStyle.CompactDialog cd = new UiStyle.CompactDialog(ctx, p);
        Dialog dlg = cd.dialog;
        LinearLayout panel = cd.root;
        panel.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 16));

        TextView titleTv = new TextView(ctx);
        titleTv.setText("Delete “" + catName + "”?");
        titleTv.setTypeface(fonts.bold);
        titleTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        titleTv.setTextColor(p.foreground);
        panel.addView(titleTv);

        String intro = ownListCount > 0
                ? (ownListCount == 1 ? "1 of your own lists" : ownListCount + " of your own lists")
                  + " will go to Recently deleted. Choose what to do with each shared list first:"
                : (sharedLists.size() == 1
                  ? "“" + sharedLists.get(0).optString("name", "List") + "” is shared. Choose what to do with it:"
                  : "This category holds shared lists. Choose what to do with each one:");
        TextView introTv = new TextView(ctx);
        introTv.setText(intro);
        introTv.setTypeface(fonts.regular);
        introTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        introTv.setLineSpacing(0, 1.3f);
        introTv.setTextColor(p.muted);
        introTv.setPadding(0, UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 12));
        panel.addView(introTv);

        ScrollView scroll = new ScrollView(ctx);
        LinearLayout choicesCol = new LinearLayout(ctx);
        choicesCol.setOrientation(LinearLayout.VERTICAL);
        scroll.addView(choicesCol);
        panel.addView(scroll, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        TextView errTv = new TextView(ctx);
        errTv.setTypeface(fonts.regular);
        errTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        errTv.setTextColor(p.danger);
        errTv.setPadding(0, UiStyle.dp(ctx, 8), 0, 0);
        errTv.setVisibility(View.GONE);
        panel.addView(errTv);

        // Per-shared-list state
        class ListChoice {
            final JSONObject list;
            final String listId;
            final String sharedId;
            final String listName;
            final boolean isOwner;
            String action; // "move", "hand-over", "leave", "everyone"
            String targetCategoryId;
            boolean moved;
            boolean remoteDone;
            String heirUserId = "";
            String heirDisplay = "";
            RadioButton handoverRb;

            ListChoice(JSONObject l) {
                this.list = l;
                this.listId = l.optString("id");
                this.sharedId = l.optString("sharedId");
                this.listName = l.optString("name", "List");
                JSONObject sh = l.optJSONObject("shared");
                this.isOwner = sh != null && myId.equals(sh.optString("owner"));
            }
        }

        List<ListChoice> choices = new ArrayList<>();
        String[] targetNames = new String[targets.size()];
        for (int i = 0; i < targets.size(); i++) targetNames[i] = targets.get(i).optString("name", "Category");
        int defaultTargetPos = defaultTarget != null ? Math.max(0, targets.indexOf(defaultTarget)) : 0;

        for (JSONObject sl : sharedLists) {
            ListChoice lc = new ListChoice(sl);
            choices.add(lc);
            lc.targetCategoryId = defaultTarget != null ? defaultTarget.optString("id") : "";
            lc.action = !targets.isEmpty() ? "move" : (lc.isOwner ? "everyone" : "leave");

            LinearLayout card = new LinearLayout(ctx);
            card.setOrientation(LinearLayout.VERTICAL);
            card.setBackground(UiStyle.surfaceBox(p.card, 0, p.line, UiStyle.dp(ctx, 1), UiStyle.dp(ctx, p.surfaceStyle.radiusCardDp)));
            card.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 10));

            TextView lTitle = new TextView(ctx);
            lTitle.setText(lc.listName);
            lTitle.setTypeface(fonts.semiBold);
            lTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
            lTitle.setTextColor(p.foreground);
            card.addView(lTitle);

            RadioGroup rg = new RadioGroup(ctx);
            rg.setOrientation(RadioGroup.VERTICAL);

            LinearLayout targetPicker = null;
            if (!targets.isEmpty()) {
                RadioButton moveRb = styledRadio(ctx, p, fonts, "Move to another category");
                moveRb.setTag("move");
                rg.addView(moveRb);

                targetPicker = new LinearLayout(ctx);
                targetPicker.setOrientation(LinearLayout.HORIZONTAL);
                targetPicker.setGravity(Gravity.CENTER_VERTICAL);
                targetPicker.setMinimumHeight(UiStyle.dp(ctx, 40));
                targetPicker.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 6));
                targetPicker.setBackground(UiStyle.pressedBox(ctx, p, p.card, p.line, 1f,
                        p.hoverHighlight, p.surfaceStyle.radiusControlDp));
                TextView pickedLbl = new TextView(ctx);
                pickedLbl.setText(targetNames[defaultTargetPos]);
                pickedLbl.setTypeface(fonts.regular);
                pickedLbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                pickedLbl.setTextColor(p.foreground);
                pickedLbl.setSingleLine(true);
                pickedLbl.setEllipsize(android.text.TextUtils.TruncateAt.END);
                targetPicker.addView(pickedLbl, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                NoticasIcons.IconView chev = new NoticasIcons.IconView(ctx, "chevron-down", 16f, p.muted);
                targetPicker.addView(chev, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 16)));
                targetPicker.setOnClickListener(v -> {
                    UiStyle.CompactDialog pcd = new UiStyle.CompactDialog(ctx, p);
                    Dialog pd = pcd.dialog;
                    LinearLayout pbox = pcd.root;
                    for (int ti = 0; ti < targetNames.length; ti++) {
                        final int pos = ti;
                        if (ti > 0) pbox.addView(UiStyle.lineView(ctx, p.selection));
                        TextView opt = new TextView(ctx);
                        opt.setText(targetNames[ti]);
                        opt.setTypeface(fonts.regular);
                        opt.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
                        opt.setTextColor(p.foreground);
                        opt.setGravity(Gravity.CENTER_VERTICAL);
                        opt.setMinHeight(UiStyle.dp(ctx, 44));
                        opt.setPadding(UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 8));
                        opt.setBackground(UiStyle.pressedControl(ctx, p));
                        opt.setOnClickListener(ov -> {
                            lc.targetCategoryId = targets.get(pos).optString("id");
                            pickedLbl.setText(targetNames[pos]);
                            pd.dismiss();
                        });
                        pbox.addView(opt, new LinearLayout.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                    }
                    pcd.show(300, 48);
                });
                LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                slp.leftMargin = UiStyle.dp(ctx, 28);
                slp.bottomMargin = UiStyle.dp(ctx, 4);
                rg.addView(targetPicker, slp);
                moveRb.setChecked(true);
            }

            boolean unavailable = !sl.optString("unavailable").isEmpty();
            if (lc.isOwner) {
                if (!targets.isEmpty() && !unavailable) {
                    RadioButton hoRb = styledRadio(ctx, p, fonts, "Ask someone to take it over…");
                    hoRb.setTag("hand-over");
                    hoRb.setEnabled(false);
                    hoRb.setAlpha(0.5f);
                    lc.handoverRb = hoRb;
                    rg.addView(hoRb);

                    // Async load longest heir via list_members
                    try {
                        host.runShareAction(new JSONObject().put("type", "list_members").put("sharedId", lc.sharedId), r -> {
                            if (!dlg.isShowing()) return;
                            JSONArray heirs = r.optJSONArray("heirs");
                            if (heirs != null && heirs.length() > 0) {
                                JSONObject h0 = heirs.optJSONObject(0);
                                if (h0 != null) {
                                    lc.heirUserId = h0.optString("id");
                                    lc.heirDisplay = personDisplay(h0.optString("name"), h0.optString("email"));
                                    hoRb.setText("Ask " + lc.heirDisplay + " to take it over");
                                    hoRb.setEnabled(true);
                                    hoRb.setAlpha(1f);
                                    return;
                                }
                            }
                            hoRb.setVisibility(View.GONE);
                        });
                    } catch (JSONException ignored) {}
                }
                RadioButton delAllRb = styledRadio(ctx, p, fonts, "Delete for everyone");
                delAllRb.setTag("everyone");
                rg.addView(delAllRb);
                if (targets.isEmpty()) delAllRb.setChecked(true);
            } else {
                RadioButton leaveRb = styledRadio(ctx, p, fonts, "Leave list");
                leaveRb.setTag("leave");
                rg.addView(leaveRb);
                if (targets.isEmpty()) leaveRb.setChecked(true);
            }

            final View pickerRef = targetPicker;
            rg.setOnCheckedChangeListener((group, checkedId) -> {
                View checked = group.findViewById(checkedId);
                if (checked != null && checked.getTag() instanceof String) {
                    lc.action = (String) checked.getTag();
                    if (pickerRef != null) {
                        pickerRef.setEnabled("move".equals(lc.action));
                        pickerRef.setAlpha("move".equals(lc.action) ? 1f : 0.4f);
                    }
                }
            });

            card.addView(rg);
            LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            clp.bottomMargin = UiStyle.dp(ctx, 10);
            choicesCol.addView(card, clp);
        }

        LinearLayout footer = new LinearLayout(ctx);
        footer.setOrientation(LinearLayout.HORIZONTAL);
        footer.setGravity(Gravity.END);
        footer.setPadding(0, UiStyle.dp(ctx, 14), 0, 0);

        Button cancelBtn = new Button(ctx);
        cancelBtn.setText("Cancel");
        UiStyle.styleSecondaryButton(cancelBtn, ctx, p, fonts);
        cancelBtn.setOnClickListener(v -> dlg.dismiss());
        footer.addView(cancelBtn);

        Button confirmBtn = new Button(ctx);
        confirmBtn.setText("Delete category");
        UiStyle.styleDangerButton(confirmBtn, ctx, p, fonts);
        LinearLayout.LayoutParams cblp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        cblp.leftMargin = UiStyle.dp(ctx, 10);
        footer.addView(confirmBtn, cblp);
        panel.addView(footer);

        confirmBtn.setOnClickListener(v -> {
            errTv.setVisibility(View.GONE);
            // Room check: each target category can hold at most 30 lists (matching moveWithoutRoom in category-delete.js)
            Map<String, Integer> addCounts = new HashMap<>();
            for (ListChoice lc : choices) {
                if ("move".equals(lc.action) || "hand-over".equals(lc.action)) {
                    String tid = lc.targetCategoryId;
                    if (tid == null || tid.isEmpty()) {
                        errTv.setText("Choose a destination category for “" + lc.listName + "”.");
                        errTv.setVisibility(View.VISIBLE);
                        return;
                    }
                    addCounts.put(tid, addCounts.getOrDefault(tid, 0) + 1);
                }
                if ("hand-over".equals(lc.action) && lc.heirUserId.isEmpty()) {
                    errTv.setText("No one is available to take over “" + lc.listName + "”.");
                    errTv.setVisibility(View.VISIBLE);
                    return;
                }
            }
            for (JSONObject t : targets) {
                String tid = t.optString("id");
                int adding = addCounts.getOrDefault(tid, 0);
                if (adding == 0) continue;
                JSONArray tl = t.optJSONArray("lists");
                int existing = tl != null ? tl.length() : 0;
                if (existing + adding > 30) {
                    errTv.setText("“" + t.optString("name", "Category") + "” doesn’t have room for all moved lists (max 30).");
                    errTv.setVisibility(View.VISIBLE);
                    return;
                }
            }

            confirmBtn.setEnabled(false);
            confirmBtn.setText("Deleting…");
            cancelBtn.setEnabled(false);
            dlg.setCancelable(false);

            // 1. Run remote sharing actions sequentially ("leave", "hand-over", "everyone"), skipping completed ops on retry
            List<ListChoice> remoteOps = new ArrayList<>();
            for (ListChoice lc : choices) {
                if (!"move".equals(lc.action) && !lc.remoteDone) remoteOps.add(lc);
            }
            final Runnable[] step = new Runnable[1];
            final int[] idx = {0};
            step[0] = () -> {
                if (idx[0] >= remoteOps.size()) {
                    // 2. Perform local moves once remote ops have succeeded
                    for (ListChoice lc : choices) {
                        if (!lc.moved && ("move".equals(lc.action) || "hand-over".equals(lc.action))) {
                            lc.moved = true;
                            try {
                                dispatchAction.accept(new JSONObject()
                                        .put("type", "list.move")
                                        .put("id", lc.listId)
                                        .put("toCategoryId", lc.targetCategoryId));
                            } catch (JSONException ignored) {}
                        }
                    }
                    try {
                        dispatchAction.accept(new JSONObject().put("type", "category.delete").put("id", catId));
                    } catch (JSONException ignored) {}
                    dlg.dismiss();
                    if (onDone != null) onDone.run();
                    return;
                }
                ListChoice lc = remoteOps.get(idx[0]++);
                try {
                    JSONObject act;
                    if ("leave".equals(lc.action)) {
                        act = new JSONObject().put("type", "leave_list").put("sharedId", lc.sharedId);
                    } else if ("hand-over".equals(lc.action)) {
                        act = new JSONObject().put("type", "request_handover")
                                .put("sharedId", lc.sharedId).put("toUserId", lc.heirUserId);
                    } else {
                        act = new JSONObject().put("type", "delete_shared_list").put("sharedId", lc.sharedId);
                    }
                    host.runShareAction(act, r -> {
                        if (!dlg.isShowing()) return;
                        if (!r.optBoolean("ok")) {
                            confirmBtn.setEnabled(true);
                            confirmBtn.setText("Delete category");
                            cancelBtn.setEnabled(true);
                            dlg.setCancelable(true);
                            errTv.setText(r.optString("error", "Couldn’t update “" + lc.listName + "”."));
                            errTv.setVisibility(View.VISIBLE);
                            return;
                        }
                        lc.remoteDone = true;
                        step[0].run();
                    });
                } catch (JSONException ignored) {
                    step[0].run();
                }
            };
            step[0].run();
        });

        cd.show(390, 24);
    }

    private static RadioButton styledRadio(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String label) {
        RadioButton rb = new RadioButton(ctx);
        rb.setText(label);
        rb.setTypeface(fonts.regular);
        rb.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        rb.setTextColor(p.foreground);
        rb.setButtonTintList(android.content.res.ColorStateList.valueOf(p.accentText));
        rb.setMinHeight(UiStyle.dp(ctx, 40));
        return rb;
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
        return UiStyle.formatPerson(name, email);
    }

    private static LinearLayout offerCard(
            Context ctx, Host host, String title, String subtitle,
            String acceptLabel, String declineLabel, Runnable onAccept, Runnable onDecline) {
        ThemePalette p = host.palette();
        LinearLayout card = new LinearLayout(ctx);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 10));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(p.card);
        bg.setCornerRadius(UiStyle.dp(ctx, p.surfaceStyle.radiusCardDp));
        bg.setStroke(UiStyle.dp(ctx, 1), p.line);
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
        tvSub.setPadding(0, UiStyle.dp(ctx, 2), 0, UiStyle.dp(ctx, 8));
        card.addView(tvSub);

        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        if (acceptLabel != null) {
            Button accept = actionButton(ctx, p, acceptLabel, false);
            accept.setOnClickListener(v -> onAccept.run());
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            lp.rightMargin = UiStyle.dp(ctx, 8);
            row.addView(accept, lp);
        }
        Button decline = actionButton(ctx, p, declineLabel, true);
        decline.setOnClickListener(v -> onDecline.run());
        row.addView(decline, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        card.addView(row);

        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.bottomMargin = UiStyle.dp(ctx, 10);
        card.setLayoutParams(clp);
        return card;
    }

    private static TextView sectionTitle(Context ctx, Host host, String text) {
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTypeface(host.monoFont(), Typeface.BOLD);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        tv.setTextColor(host.palette().accentText);
        tv.setPadding(0, UiStyle.dp(ctx, 12), 0, UiStyle.dp(ctx, 4));
        return tv;
    }

    private static TextView mutedLabel(Context ctx, ThemePalette p, String text) {
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tv.setTextColor(p.muted);
        tv.setPadding(0, UiStyle.dp(ctx, 4), 0, UiStyle.dp(ctx, 6));
        return tv;
    }

    private static TextView errorLabel(Context ctx, ThemePalette p, String text) {
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tv.setTextColor(p.danger);
        tv.setPadding(0, UiStyle.dp(ctx, 4), 0, UiStyle.dp(ctx, 6));
        return tv;
    }

    private static Button actionButton(Context ctx, ThemePalette p, String label, boolean danger) {
        Button btn = new Button(ctx);
        btn.setText(label);
        btn.setAllCaps(false);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        btn.setTextColor(p.primaryInk);
        btn.setBackground(UiStyle.controlBox(ctx, p, danger ? p.danger : p.primaryFill, 0, 0f));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = UiStyle.dp(ctx, 6);
        btn.setLayoutParams(lp);
        return btn;
    }

    private static LinearLayout paddedBox(Context ctx) {
        LinearLayout ll = new LinearLayout(ctx);
        ll.setOrientation(LinearLayout.VERTICAL);
        ll.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 12));
        return ll;
    }
}
