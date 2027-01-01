package com.grupico.noticas;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.io.File;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

/**
 * Live host-JVM JNI integration tests exercising `libnoticas_core.so` directly through `NoticasCore`.
 */
public final class NoticasCoreJniTest {
    private static File tempDir() throws Exception {
        return Files.createTempDirectory("noticas-jni-test-").toFile();
    }

    @Test
    public void demoWorkspaceTransitionsSearchShareAndBackupsWorkOverJni() throws Exception {
        File dir = tempDir();
        String path = dir.getAbsolutePath();
        long now = 1_800_000_000_000L;

        // 1. Open demo workspace
        JSONObject opened = new JSONObject(NoticasCore.nativeOpenLocal(path, true));
        assertTrue(opened.getBoolean("ok"));
        JSONObject board = opened.getJSONObject("board");
        JSONArray cats = board.getJSONArray("categories");
        assertEquals(2, cats.length());
        String listId = cats.getJSONObject(0).getJSONArray("lists").getJSONObject(0).getString("id");

        // 2. Add task with emoji (verifies lossless UTF-16 JNI round-trip)
        JSONObject added = new JSONObject(NoticasCore.nativeTransition(
                path,
                new JSONObject()
                        .put("type", "task.add")
                        .put("listId", listId)
                        .put("id", "jni-task-1")
                        .put("title", "Launch native Android 🚀")
                        .put("details", "Zero WebView overhead")
                        .put("reminder", new JSONObject().put("date", "2031-06-15").put("time", "09:30"))
                        .toString(),
                now));
        assertTrue(added.getBoolean("ok"));
        assertTrue(added.getJSONArray("pendingReminders").length() >= 1);

        // 3. Search finds the new task
        JSONObject search = new JSONObject(NoticasCore.nativeSearch(path, "WebView"));
        assertTrue(search.getBoolean("ok"));
        assertEquals(1, search.getJSONArray("results").length());
        assertEquals("Launch native Android 🚀", search.getJSONArray("results").getJSONObject(0).getString("title"));

        // 4. Attach encrypted image and decrypt it back via JNI
        byte[] fakeJpeg = new byte[]{(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, 1, 2, 3, 4, 5};
        JSONObject withImg = new JSONObject(NoticasCore.nativeAttachImage(
                path, "", "", "jni-task-1", fakeJpeg, 800, 600, now + 1000));
        assertTrue(withImg.getBoolean("ok"));
        JSONObject ref = withImg.getJSONObject("board")
                .getJSONArray("categories").getJSONObject(0)
                .getJSONArray("lists").getJSONObject(0)
                .getJSONArray("tasks").getJSONObject(0)
                .getJSONArray("images").getJSONObject(0);
        byte[] decrypted = NoticasCore.nativeLoadImage(path, "", "", "", ref.toString());
        assertArrayEquals(fakeJpeg, decrypted);

        // 5. Reminder notification action ("done") mutates persisted workspace directly
        JSONObject doneRes = new JSONObject(NoticasCore.nativeApplyReminderAction(path, "done", "jni-task-1", now + 2000));
        assertTrue(doneRes.getBoolean("ok"));
        assertTrue(doneRes.getJSONObject("board")
                .getJSONArray("categories").getJSONObject(0)
                .getJSONArray("lists").getJSONObject(0)
                .getJSONArray("tasks").getJSONObject(0)
                .getBoolean("done"));

        // 6. Incoming share ingestion
        JSONObject shared = new JSONObject(NoticasCore.nativeIngestShare(
                path, listId, "Shared Article", "https://noticas.org", "[]", now + 3000));
        assertTrue(shared.getBoolean("ok"));
        JSONObject searchShared = new JSONObject(NoticasCore.nativeSearch(path, "Shared Article"));
        assertEquals(1, searchShared.getJSONArray("results").length());

        // 7. Export .zip backup & import into a fresh directory
        byte[] zipBytes = NoticasCore.nativeExportBackup(path, "", "", "backup");
        assertTrue(zipBytes.length > 100);
        File dir2 = tempDir();
        JSONObject restored = new JSONObject(NoticasCore.nativeImportBackup(dir2.getAbsolutePath(), zipBytes));
        assertTrue(restored.getBoolean("ok"));
        JSONObject searchRestored = new JSONObject(NoticasCore.nativeSearch(dir2.getAbsolutePath(), "WebView"));
        assertEquals(1, searchRestored.getJSONArray("results").length());

        // 8. Personal mode starts logged out when no account exists
        File dir3 = tempDir();
        JSONObject loggedOut = new JSONObject(NoticasCore.nativeOpenLocal(dir3.getAbsolutePath(), false));
        assertTrue(loggedOut.getBoolean("ok"));
        assertFalse(loggedOut.getBoolean("signedIn"));
    }

    @Test
    public void itemOfOnlyAnImageIsAddedWithIt() throws Exception {
        String path = tempDir().getAbsolutePath();
        long now = 1_800_000_000_000L;
        JSONObject opened = new JSONObject(NoticasCore.nativeOpenLocal(path, true));
        String listId = opened.getJSONObject("board").getJSONArray("categories").getJSONObject(0)
                .getJSONArray("lists").getJSONObject(0).getString("id");
        byte[] jpeg = new byte[]{(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, 1, 2, 3};
        for (String kind : new String[]{"note", "task"}) {
            JSONObject ref = new JSONObject(NoticasCore.nativeStoreImage(path, jpeg, 80, 60)).getJSONObject("image");
            JSONObject added = new JSONObject(NoticasCore.nativeTransition(path, new JSONObject()
                    .put("type", "task.add").put("listId", listId).put("id", "only-image-" + kind).put("kind", kind)
                    .put("title", "").put("details", "").put("images", new JSONArray().put(ref)).toString(), now));
            assertTrue(added.optString("error"), added.getBoolean("ok"));
            JSONObject item = added.getJSONObject("board").getJSONArray("categories").getJSONObject(0)
                    .getJSONArray("lists").getJSONObject(0).getJSONArray("tasks").getJSONObject(0);
            assertEquals("only-image-" + kind, item.getString("id"));
            assertArrayEquals(jpeg, NoticasCore.nativeLoadImage(path, "", "", "",
                    item.getJSONArray("images").getJSONObject(0).toString()));
        }
    }

    @Test
    public void externalWorkspaceFileEditsInvalidateJniCacheImmediately() throws Exception {
        File dir = tempDir();
        String path = dir.getAbsolutePath();
        long now = 1_800_000_000_000L;

        JSONObject opened = new JSONObject(NoticasCore.nativeOpenLocal(path, true));
        assertTrue(opened.getBoolean("ok"));
        String listId = opened.getJSONObject("board")
                .getJSONArray("categories").getJSONObject(0)
                .getJSONArray("lists").getJSONObject(0).getString("id");

        JSONObject added = new JSONObject(NoticasCore.nativeTransition(
                path,
                new JSONObject().put("type", "task.add").put("listId", listId).put("id", "ext-t1").put("title", "Before External Edit").toString(),
                now));
        assertTrue(added.getBoolean("ok"));

        // Modify workspace.json directly from Java without calling JNI
        File wsFile = new File(dir, "workspace.json");
        String raw = new String(Files.readAllBytes(wsFile.toPath()), java.nio.charset.StandardCharsets.UTF_8);
        assertTrue(raw.contains("Before External Edit"));
        String updated = raw.replace("Before External Edit", "After Direct Java File Write");
        Files.write(wsFile.toPath(), updated.getBytes(java.nio.charset.StandardCharsets.UTF_8));

        JSONObject search = new JSONObject(NoticasCore.nativeSearch(path, "After Direct Java File Write"));
        assertTrue(search.getBoolean("ok"));
        assertEquals(1, search.getJSONArray("results").length());

        JSONObject reopened = new JSONObject(NoticasCore.nativeOpenLocal(path, true));
        assertTrue(reopened.getBoolean("ok"));
        assertEquals(
                "After Direct Java File Write",
                reopened.getJSONObject("board")
                        .getJSONArray("categories").getJSONObject(0)
                        .getJSONArray("lists").getJSONObject(0)
                        .getJSONArray("tasks").getJSONObject(0).getString("title"));
    }

    @Test
    public void sharedListFullLifecycleAndCryptoOverJni() throws Exception {
        try (MockSupabaseServer cloud = new MockSupabaseServer()) {
            String url = cloud.baseUrl();
            String pk = "sb_publishable_test";
            long now = 1_800_000_000_000L;

            String aliceDir = tempDir().getAbsolutePath();
            String bobDir = tempDir().getAbsolutePath();
            String carolDir = tempDir().getAbsolutePath();

            // 1. Sign up and sign in 3 real E2EE accounts over JNI (PBKDF2 + HKDF + P-256 ECDH/ECDSA)
            JSONObject aliceUp = signUpAndSignIn(aliceDir, url, pk, "alice@noticas.test", "alice-strong-password-1");
            JSONObject bobUp = signUpAndSignIn(bobDir, url, pk, "bob@noticas.test", "bob-strong-password-2");
            JSONObject carolUp = signUpAndSignIn(carolDir, url, pk, "carol@noticas.test", "carol-strong-password-3");
            assertTrue(aliceUp.getBoolean("ok") && aliceUp.getBoolean("signedIn"));
            assertTrue(bobUp.getBoolean("ok") && bobUp.getBoolean("signedIn"));
            assertTrue(carolUp.getBoolean("ok") && carolUp.getBoolean("signedIn"));
            String bobId = bobUp.getString("accountId");
            String carolId = carolUp.getString("accountId");

            String aliceListId = aliceUp.getJSONObject("board")
                    .getJSONArray("categories").getJSONObject(0)
                    .getJSONArray("lists").getJSONObject(0).getString("id");
            assertTrue(new JSONObject(NoticasCore.nativeTransition(
                    aliceDir,
                    new JSONObject().put("type", "task.add").put("listId", aliceListId).put("title", "Secret Groceries 🥑").toString(),
                    now)).getBoolean("ok"));

            // 2. Alice shares list with Bob (editor)
            JSONObject shared = new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject().put("type", "share_list").put("listId", aliceListId).put("email", "bob@noticas.test").put("role", "editor").toString()));
            assertTrue(shared.optString("error"), shared.getBoolean("ok"));
            String sharedId = shared.getString("sharedId");
            assertEquals("invited", shared.getString("inviteStatus"));

            // Verify server ciphertext is v2 envelope with zero plaintext leakage and grant is v1 wrapped/signed
            JSONObject serverRow = cloud.sharedLists.get(sharedId);
            assertTrue(serverRow.getString("ciphertext").startsWith("v2.1."));
            assertFalse(serverRow.getString("ciphertext").contains("Secret Groceries"));
            assertEquals(2, cloud.listMembers.size());
            assertTrue(cloud.listMembers.get(1).getString("wrapped_key").startsWith("v1."));
            assertTrue(cloud.listMembers.get(1).getString("signature").startsWith("v1."));

            // 3. Bob queries offers -> decrypts list name & count -> accepts offer
            JSONObject bobOffers = new JSONObject(NoticasCore.nativeShareAction(
                    bobDir, url, pk, new JSONObject().put("type", "offers").toString()));
            assertTrue(bobOffers.getBoolean("ok"));
            assertEquals(1, bobOffers.getJSONArray("listOffers").length());
            assertEquals(sharedId, bobOffers.getJSONArray("listOffers").getJSONObject(0).getString("sharedId"));

            JSONObject bobAccepted = new JSONObject(NoticasCore.nativeShareAction(
                    bobDir, url, pk,
                    new JSONObject().put("type", "accept_offer").put("offerKind", "list").put("sharedId", sharedId).toString()));
            assertTrue(bobAccepted.optString("error"), bobAccepted.getBoolean("ok"));
            String bobLocalListId = bobAccepted.getString("listId");

            // 4. Bob adds a task & syncs; Alice syncs and sees Bob's task via E2EE 3-way merge
            assertTrue(new JSONObject(NoticasCore.nativeTransition(
                    bobDir,
                    new JSONObject().put("type", "task.add").put("listId", bobLocalListId).put("title", "From Bob JNI").toString(),
                    now + 1000)).getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeSync(bobDir, url, pk)).getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeSync(aliceDir, url, pk)).getBoolean("ok"));
            JSONObject aliceSearch = new JSONObject(NoticasCore.nativeSearch(aliceDir, "From Bob JNI"));
            assertEquals(1, aliceSearch.getJSONArray("results").length());

            // 5. Alice invites Carol, views members, removes Carol -> key rotates to epoch 2
            JSONObject invCarol = new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject().put("type", "invite_list").put("sharedId", sharedId).put("email", "carol@noticas.test").put("role", "viewer").toString()));
            assertTrue(invCarol.getBoolean("ok"));
            JSONObject members = new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject().put("type", "list_members").put("sharedId", sharedId).toString()));
            assertTrue(members.getBoolean("ok"));
            assertTrue(members.getBoolean("isOwner"));
            assertEquals(2, members.getJSONArray("members").length());

            JSONObject rmCarol = new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject().put("type", "remove_list_member").put("sharedId", sharedId).put("memberId", carolId).toString()));
            assertTrue(rmCarol.optString("error"), rmCarol.getBoolean("ok"));
            assertEquals(2, cloud.sharedLists.get(sharedId).getInt("epoch"));
            // Bob still syncs cleanly at epoch 2
            assertTrue(new JSONObject(NoticasCore.nativeSync(bobDir, url, pk)).getBoolean("ok"));

            // 6. Ownership handover: Alice requests -> withdraws -> re-requests -> Bob verifies & accepts -> rotates to epoch 3
            JSONObject req1 = new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject().put("type", "request_handover").put("sharedId", sharedId).put("toUserId", bobId).toString()));
            assertTrue(req1.optString("error"), req1.getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject().put("type", "withdraw_handover").put("sharedId", sharedId).toString())).getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject().put("type", "request_handover").put("sharedId", sharedId).put("toUserId", bobId).toString())).getBoolean("ok"));

            JSONObject bobHandoverOffers = new JSONObject(NoticasCore.nativeShareAction(
                    bobDir, url, pk, new JSONObject().put("type", "offers").toString()));
            assertEquals(1, bobHandoverOffers.getJSONArray("handoverOffers").length());

            JSONObject bobTakes = new JSONObject(NoticasCore.nativeShareAction(
                    bobDir, url, pk,
                    new JSONObject().put("type", "accept_offer").put("offerKind", "handover").put("sharedId", sharedId).toString()));
            assertTrue(bobTakes.optString("error"), bobTakes.getBoolean("ok"));
            assertEquals(bobId, cloud.sharedLists.get(sharedId).getString("owner_id"));
            assertEquals(3, cloud.sharedLists.get(sharedId).getInt("epoch"));

            // Alice syncs, follows signed handover chain, then leaves; Bob unshares back to personal list
            assertTrue(new JSONObject(NoticasCore.nativeSync(aliceDir, url, pk)).getBoolean("ok"));
            JSONObject aliceLeft = new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject().put("type", "leave_list").put("sharedId", sharedId).toString()));
            assertTrue(aliceLeft.optString("error"), aliceLeft.getBoolean("ok"));

            JSONObject bobUnshared = new JSONObject(NoticasCore.nativeShareAction(
                    bobDir, url, pk,
                    new JSONObject().put("type", "unshare_list").put("sharedId", sharedId).toString()));
            assertTrue(bobUnshared.optString("error"), bobUnshared.getBoolean("ok"));
            assertFalse(cloud.sharedLists.containsKey(sharedId));
        }
    }

    @Test
    public void sharedCategoryFullLifecycleAndCryptoOverJni() throws Exception {
        try (MockSupabaseServer cloud = new MockSupabaseServer()) {
            String url = cloud.baseUrl();
            String pk = "sb_publishable_test";
            long now = 1_800_000_000_000L;

            String aliceDir = tempDir().getAbsolutePath();
            String bobDir = tempDir().getAbsolutePath();
            String carolDir = tempDir().getAbsolutePath();

            JSONObject aliceUp = signUpAndSignIn(aliceDir, url, pk, "alice-cat@noticas.test", "alice-strong-password-1");
            JSONObject bobUp = signUpAndSignIn(bobDir, url, pk, "bob-cat@noticas.test", "bob-strong-password-2");
            JSONObject carolUp = signUpAndSignIn(carolDir, url, pk, "carol-cat@noticas.test", "carol-strong-password-3");
            String carolId = carolUp.getString("accountId");

            // Alice creates a category with 2 lists and shares it with Bob
            JSONObject catAdded = new JSONObject(NoticasCore.nativeTransition(
                    aliceDir, new JSONObject().put("type", "category.add").put("name", "Team Project").toString(), now));
            JSONArray cats = catAdded.getJSONObject("board").getJSONArray("categories");
            String teamCatId = cats.getJSONObject(cats.length() - 1).getString("id");
            assertTrue(new JSONObject(NoticasCore.nativeTransition(
                    aliceDir, new JSONObject().put("type", "list.add").put("categoryId", teamCatId).put("name", "Sprint").toString(), now + 100)).getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeTransition(
                    aliceDir, new JSONObject().put("type", "list.add").put("categoryId", teamCatId).put("name", "Backlog").toString(), now + 200)).getBoolean("ok"));

            JSONObject catShared = new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject().put("type", "share_category").put("categoryId", teamCatId).put("email", "bob-cat@noticas.test").toString()));
            assertTrue(catShared.optString("error"), catShared.getBoolean("ok"));
            String scId = catShared.getString("sharedCategoryId");
            assertTrue(cloud.sharedCategories.get(scId).getString("ciphertext").startsWith("v2."));

            // Bob checks offers -> sees decrypted category offer with 2 lists -> accepts
            JSONObject bobOffers = new JSONObject(NoticasCore.nativeShareAction(
                    bobDir, url, pk, new JSONObject().put("type", "offers").toString()));
            assertEquals(1, bobOffers.getJSONArray("categoryOffers").length());
            assertEquals("Team Project", bobOffers.getJSONArray("categoryOffers").getJSONObject(0).getString("name"));
            assertEquals(2, bobOffers.getJSONArray("categoryOffers").getJSONObject(0).getInt("listCount"));

            JSONObject bobAcc = new JSONObject(NoticasCore.nativeShareAction(
                    bobDir, url, pk,
                    new JSONObject().put("type", "accept_offer").put("offerKind", "category").put("categoryId", scId).toString()));
            assertTrue(bobAcc.optString("error"), bobAcc.getBoolean("ok"));

            // Bob adds a new list inside the shared category and syncs; Alice syncs and sees all 3 lists
            String bobCatLocalId = bobAcc.getJSONObject("board").getString("selectedId");
            assertTrue(new JSONObject(NoticasCore.nativeTransition(
                    bobDir, new JSONObject().put("type", "list.add").put("categoryId", bobCatLocalId).put("name", "QA").toString(), now + 500)).getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeSync(bobDir, url, pk)).getBoolean("ok"));
            JSONObject aliceSynced = new JSONObject(NoticasCore.nativeSync(aliceDir, url, pk));
            assertTrue(aliceSynced.getBoolean("ok"));
            JSONArray aliceCats = aliceSynced.getJSONObject("board").getJSONArray("categories");
            int qaFound = 0;
            for (int i = 0; i < aliceCats.length(); i++) {
                JSONObject c = aliceCats.getJSONObject(i);
                if (scId.equals(c.optString("sharedCategoryId"))) {
                    assertEquals(3, c.getJSONArray("lists").length());
                    qaFound = 1;
                }
            }
            assertEquals(1, qaFound);

            // Alice invites Carol, views category members, removes Carol -> epoch rotates to 2
            assertTrue(new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject().put("type", "invite_category").put("sharedCategoryId", scId).put("email", "carol-cat@noticas.test").toString())).getBoolean("ok"));
            JSONObject catMembers = new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject().put("type", "category_members").put("sharedCategoryId", scId).toString()));
            assertEquals(2, catMembers.getJSONArray("members").length());
            JSONObject rmCarol = new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject().put("type", "remove_category_member").put("sharedCategoryId", scId).put("memberId", carolId).toString()));
            assertTrue(rmCarol.optString("error"), rmCarol.getBoolean("ok"));
            assertEquals(2, cloud.sharedCategories.get(scId).getInt("epoch"));

            // Bob leaves category; Alice unshares category back to personal
            assertTrue(new JSONObject(NoticasCore.nativeShareAction(
                    bobDir, url, pk,
                    new JSONObject().put("type", "leave_category").put("sharedCategoryId", scId).toString())).getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject().put("type", "unshare_category").put("sharedCategoryId", scId).toString())).getBoolean("ok"));
            assertFalse(cloud.sharedCategories.containsKey(scId));
        }
    }

    @Test
    public void accountNameAndRecoveryCodeTableWorkOverJni() throws Exception {
        try (MockSupabaseServer cloud = new MockSupabaseServer()) {
            String url = cloud.baseUrl();
            String pk = "sb_publishable_test";
            String dir = java.nio.file.Files.createTempDirectory("noticas-acc-test-").toFile().getAbsolutePath();

            JSONObject su = signUpAndSignIn(dir, url, pk, "elias@noticas.test", "secret-pass-123");
            assertTrue(su.optString("error"), su.getBoolean("ok"));

            // Set display name
            JSONObject setName = new JSONObject(NoticasCore.nativeShareAction(
                    dir, url, pk, new JSONObject().put("type", "account_set_name").put("name", "Elias").toString()));
            assertTrue(setName.optString("error"), setName.getBoolean("ok"));
            assertEquals("Elias", setName.optString("accountName"));

            // Recovery status initially false
            JSONObject st0 = new JSONObject(NoticasCore.nativeShareAction(
                    dir, url, pk, new JSONObject().put("type", "account_recovery_status").toString()));
            assertTrue(st0.getBoolean("ok"));
            assertFalse(st0.getBoolean("hasRecoveryCode"));

            // Generate recovery code -> stored in noticas_recovery_codes table
            JSONObject gen = new JSONObject(NoticasCore.nativeGenerateRecoveryCode(dir, url, pk));
            assertTrue(gen.optString("error"), gen.getBoolean("ok"));
            assertFalse(gen.optString("code").isEmpty());
            assertEquals(1, cloud.recoveryCodes.size());

            // Recovery status now true
            JSONObject st1 = new JSONObject(NoticasCore.nativeShareAction(
                    dir, url, pk, new JSONObject().put("type", "account_recovery_status").toString()));
            assertTrue(st1.getBoolean("ok"));
            assertTrue(st1.getBoolean("hasRecoveryCode"));
        }
    }

    @Test
    public void httpsClientInitializesWebPkiRootsAndReturnsCleanUnreachableError() throws Exception {
        int closedPort;
        try (java.net.ServerSocket probe = new java.net.ServerSocket(0)) {
            closedPort = probe.getLocalPort();
        }
        String dir = java.nio.file.Files.createTempDirectory("noticas-https-test-").toFile().getAbsolutePath();
        String raw = NoticasCore.nativeSignIn(
                dir, "https://127.0.0.1:" + closedPort, "sb_publishable_test", "alice@example.com", "password1234");
        JSONObject res = new JSONObject(raw);
        assertFalse(res.getBoolean("ok"));
        assertFalse(res.optString("error").isEmpty());
    }

    private static JSONObject findListBySharedId(JSONObject board, String sharedId) throws Exception {
        JSONArray cats = board.getJSONArray("categories");
        for (int i = 0; i < cats.length(); i++) {
            JSONArray lists = cats.getJSONObject(i).getJSONArray("lists");
            for (int j = 0; j < lists.length(); j++) {
                JSONObject l = lists.getJSONObject(j);
                if (sharedId.equals(l.optString("sharedId"))) {
                    return l;
                }
            }
        }
        return null;
    }

    private static List<String> taskTitles(JSONObject list) throws Exception {
        List<String> out = new ArrayList<>();
        JSONArray tasks = list.optJSONArray("tasks");
        if (tasks == null) return out;
        for (int i = 0; i < tasks.length(); i++) {
            out.add(tasks.getJSONObject(i).optString("title"));
        }
        return out;
    }

    @Test
    public void wave3Bug18SaveSharedListCasConflictAndHttpErrorPreserveAndMergeOverJni() throws Exception {
        try (MockSupabaseServer cloud = new MockSupabaseServer()) {
            String url = cloud.baseUrl();
            String pk = "sb_publishable_test";
            String aliceDir = tempDir().getAbsolutePath();
            String bobDir = tempDir().getAbsolutePath();
            long now = 1_800_100_000_000L;

            JSONObject aliceUp = signUpAndSignIn(aliceDir, url, pk, "a18@noticas.test", "alice-strong-pw-123");
            assertTrue(signUpAndSignIn(bobDir, url, pk, "b18@noticas.test", "bob-strong-pw-123").getBoolean("ok"));
            String aliceListId = aliceUp.getJSONObject("board")
                    .getJSONArray("categories").getJSONObject(0)
                    .getJSONArray("lists").getJSONObject(0).getString("id");

            JSONObject shared = new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject().put("type", "share_list").put("listId", aliceListId)
                            .put("email", "b18@noticas.test").put("role", "editor").toString()));
            assertTrue(shared.getBoolean("ok"));
            String sid = shared.getString("sharedId");

            JSONObject bobAcc = new JSONObject(NoticasCore.nativeShareAction(
                    bobDir, url, pk,
                    new JSONObject().put("type", "accept_offer").put("offerKind", "list").put("sharedId", sid).toString()));
            String bobListId = bobAcc.getString("listId");

            // Bob commits snap1 (no extra item yet beyond initial) and syncs Alice once so Alice has baseline
            assertTrue(new JSONObject(NoticasCore.nativeSync(aliceDir, url, pk)).getBoolean("ok"));
            JSONObject snap1 = new JSONObject(cloud.sharedLists.get(sid).toString());

            // Bob adds "Bob Concurrent" and captures encrypted snap2, then rolls server back to snap1 until save hook fires
            assertTrue(new JSONObject(NoticasCore.nativeTransition(
                    bobDir, new JSONObject().put("type", "task.add").put("listId", bobListId).put("title", "Bob Concurrent").toString(),
                    now + 100)).getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeSync(bobDir, url, pk)).getBoolean("ok"));
            JSONObject snap2 = new JSONObject(cloud.sharedLists.get(sid).toString());
            cloud.sharedLists.put(sid, snap1);

            // Alice adds "Alice Offline" locally; first sync fails save RPC with 500 -> must NOT wipe "Alice Offline"
            assertTrue(new JSONObject(NoticasCore.nativeTransition(
                    aliceDir, new JSONObject().put("type", "task.add").put("listId", aliceListId).put("title", "Alice Offline").toString(),
                    now + 200)).getBoolean("ok"));
            AtomicInteger mode = new AtomicInteger(1); // 1 = 500 error, 2 = inject snap2 CAS once, 0 = normal
            cloud.hooks.add((ex, actor, method, path, q, body) -> {
                if ("POST".equals(method) && "/rest/v1/rpc/noticas_save_shared_list".equals(path)) {
                    int m = mode.getAndSet(0);
                    if (m == 1) {
                        MockSupabaseServer.sendJson(ex, 500, "{\"message\":\"transient error\"}");
                        return true;
                    }
                    if (m == 2) {
                        cloud.sharedLists.put(sid, snap2);
                        return false;
                    }
                }
                return false;
            });

            JSONObject s1 = new JSONObject(NoticasCore.nativeSync(aliceDir, url, pk));
            assertTrue(s1.getBoolean("ok"));
            List<String> titlesAfter500 = taskTitles(findListBySharedId(s1.getJSONObject("board"), sid));
            assertTrue("500 must preserve Alice Offline: " + titlesAfter500, titlesAfter500.contains("Alice Offline"));

            // Next sync triggers CAS [snap2] on first save -> re-merges and saves BOTH Alice Offline and Bob Concurrent
            mode.set(2);
            JSONObject s2 = new JSONObject(NoticasCore.nativeSync(aliceDir, url, pk));
            assertTrue(s2.getBoolean("ok"));
            List<String> titlesMerged = taskTitles(findListBySharedId(s2.getJSONObject("board"), sid));
            assertTrue("Merged must contain Alice Offline: " + titlesMerged, titlesMerged.contains("Alice Offline"));
            assertTrue("Merged must contain Bob Concurrent: " + titlesMerged, titlesMerged.contains("Bob Concurrent"));

            // Verify Bob receives "Alice Offline" too
            JSONObject bobFinal = new JSONObject(NoticasCore.nativeSync(bobDir, url, pk));
            List<String> bobTitles = taskTitles(findListBySharedId(bobFinal.getJSONObject("board"), sid));
            assertTrue(bobTitles.contains("Alice Offline"));
            assertTrue(bobTitles.contains("Bob Concurrent"));
        }
    }

    @Test
    public void wave3Bug19And20RotateListKeyCasConflictAndMergeBaseOverJni() throws Exception {
        try (MockSupabaseServer cloud = new MockSupabaseServer()) {
            String url = cloud.baseUrl();
            String pk = "sb_publishable_test";
            String aliceDir = tempDir().getAbsolutePath();
            String bobDir = tempDir().getAbsolutePath();
            String carolDir = tempDir().getAbsolutePath();
            long now = 1_800_200_000_000L;

            JSONObject aliceUp = signUpAndSignIn(aliceDir, url, pk, "a19@noticas.test", "alice-strong-pw-123");
            signUpAndSignIn(bobDir, url, pk, "b19@noticas.test", "bob-strong-pw-123");
            String carolId = signUpAndSignIn(carolDir, url, pk, "c19@noticas.test", "carol-strong-pw-123").getString("accountId");

            String aliceListId = aliceUp.getJSONObject("board")
                    .getJSONArray("categories").getJSONObject(0)
                    .getJSONArray("lists").getJSONObject(0).getString("id");
            String sid = new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject().put("type", "share_list").put("listId", aliceListId)
                            .put("email", "b19@noticas.test").put("role", "editor").toString())).getString("sharedId");
            String bobListId = new JSONObject(NoticasCore.nativeShareAction(
                    bobDir, url, pk,
                    new JSONObject().put("type", "accept_offer").put("offerKind", "list").put("sharedId", sid).toString())).getString("listId");
            assertTrue(new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject().put("type", "invite_list").put("sharedId", sid)
                            .put("email", "c19@noticas.test").put("role", "viewer").toString())).getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeSync(aliceDir, url, pk)).getBoolean("ok"));

            JSONObject snap1 = new JSONObject(cloud.sharedLists.get(sid).toString());
            assertTrue(new JSONObject(NoticasCore.nativeTransition(
                    bobDir, new JSONObject().put("type", "task.add").put("listId", bobListId).put("title", "Bob v2 Task").toString(),
                    now + 100)).getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeSync(bobDir, url, pk)).getBoolean("ok"));
            JSONObject snap2 = new JSONObject(cloud.sharedLists.get(sid).toString());

            // Bug 19: Persistent CAS conflict on rotate fails cleanly and leaves pin.epoch at 1
            AtomicInteger mode = new AtomicInteger(1); // 1 = always CAS conflict, 2 = inject snap2 once
            cloud.hooks.add((ex, actor, method, path, q, body) -> {
                if ("POST".equals(method) && "/rest/v1/rpc/noticas_rotate_list_key".equals(path)) {
                    if (mode.get() == 1) {
                        MockSupabaseServer.sendJson(ex, 200, new JSONArray().put(snap2).toString());
                        return true;
                    }
                    if (mode.compareAndSet(2, 0)) {
                        cloud.sharedLists.put(sid, snap2);
                        return false;
                    }
                }
                return false;
            });

            JSONObject failRot = new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject().put("type", "remove_list_member").put("sharedId", sid).put("memberId", carolId).toString()));
            assertFalse(failRot.getBoolean("ok"));
            JSONObject openAfterFail = new JSONObject(NoticasCore.nativeOpenLocal(aliceDir, false));
            assertEquals(1, findListBySharedId(openAfterFail.getJSONObject("board"), sid)
                    .getJSONObject("shared").getInt("epoch"));

            // Bug 19 + 20: Single CAS conflict retries & rotates to epoch 2, and next sync keeps Bob v2 Task
            cloud.sharedLists.put(sid, snap1);
            mode.set(2);
            JSONObject okRot = new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject().put("type", "remove_list_member").put("sharedId", sid).put("memberId", carolId).toString()));
            assertTrue(okRot.optString("error"), okRot.getBoolean("ok"));
            assertEquals(2, cloud.sharedLists.get(sid).getInt("epoch"));

            JSONObject synced = new JSONObject(NoticasCore.nativeSync(aliceDir, url, pk));
            assertTrue(synced.getBoolean("ok"));
            List<String> titles = taskTitles(findListBySharedId(synced.getJSONObject("board"), sid));
            assertTrue("Bug 20: Bob v2 Task must not be deleted after rotation: " + titles, titles.contains("Bob v2 Task"));
        }
    }

    @Test
    public void wave3Bug21SharedCategory30ListCapSetsAsideOverflowListOverJni() throws Exception {
        try (MockSupabaseServer cloud = new MockSupabaseServer()) {
            String url = cloud.baseUrl();
            String pk = "sb_publishable_test";
            String aliceDir = tempDir().getAbsolutePath();
            String bobDir = tempDir().getAbsolutePath();
            long now = 1_800_300_000_000L;

            JSONObject aliceUp = signUpAndSignIn(aliceDir, url, pk, "a21@noticas.test", "alice-strong-pw-123");
            signUpAndSignIn(bobDir, url, pk, "b21@noticas.test", "bob-strong-pw-123");
            String aliceCatId = aliceUp.getJSONObject("board").getJSONArray("categories").getJSONObject(0).getString("id");
            // Ensure Alice has a second personal category so overflow has an explicit personal home to move into
            JSONObject addCat = new JSONObject(NoticasCore.nativeTransition(
                    aliceDir, new JSONObject().put("type", "category.add").put("name", "Home Backup Cat").toString(), now));
            assertTrue(addCat.getBoolean("ok"));

            JSONObject sharedCat = new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject().put("type", "share_category").put("categoryId", aliceCatId)
                            .put("email", "b21@noticas.test").toString()));
            assertTrue(sharedCat.optString("error"), sharedCat.getBoolean("ok"));
            String scId = sharedCat.getString("sharedCategoryId");

            JSONObject bobAcc = new JSONObject(NoticasCore.nativeShareAction(
                    bobDir, url, pk,
                    new JSONObject().put("type", "accept_offer").put("offerKind", "category").put("categoryId", scId).toString()));
            assertTrue(bobAcc.optString("error"), bobAcc.getBoolean("ok"));
            String bobCatLocalId = bobAcc.getJSONObject("board").getString("selectedId");

            // Fill shared category to 30 lists via Bob
            int currentCount = 0;
            JSONArray aliceLists0 = findCategoryBySharedId(sharedCat.getJSONObject("board"), scId).getJSONArray("lists");
            currentCount = aliceLists0.length();
            for (int i = currentCount; i < 30; i++) {
                assertTrue(new JSONObject(NoticasCore.nativeTransition(
                        bobDir,
                        new JSONObject().put("type", "list.add").put("categoryId", bobCatLocalId).put("name", "Fill " + i).toString(),
                        now + i)).getBoolean("ok"));
            }
            assertTrue(new JSONObject(NoticasCore.nativeSync(bobDir, url, pk)).getBoolean("ok"));

            // Offline, Alice adds one more local list inside the shared category (will exceed 30!)
            JSONObject overAdd = new JSONObject(NoticasCore.nativeTransition(
                    aliceDir,
                    new JSONObject().put("type", "list.add").put("categoryId", aliceCatId).put("name", "Overflow List").toString(),
                    now + 5000));
            assertTrue(overAdd.getBoolean("ok"));
            String overflowListId = findListByName(overAdd.getJSONObject("board"), "Overflow List").getString("id");
            assertTrue(new JSONObject(NoticasCore.nativeTransition(
                    aliceDir,
                    new JSONObject().put("type", "task.add").put("listId", overflowListId).put("title", "Saved Overflow Item").toString(),
                    now + 5001)).getBoolean("ok"));

            JSONObject synced = new JSONObject(NoticasCore.nativeSync(aliceDir, url, pk));
            assertTrue(synced.getBoolean("ok"));
            JSONObject syncedBoard = synced.getJSONObject("board");
            assertTrue(findListByNameInCategory(findCategoryBySharedId(syncedBoard, scId), "Overflow List") == null);
            JSONObject movedList = findListByName(syncedBoard, "Overflow List");
            assertNotNull("30-list overflow must set list aside into a personal category, not drop it", movedList);
            assertTrue(taskTitles(movedList).contains("Saved Overflow Item"));
            assertTrue(synced.optJSONArray("notices") != null && synced.getJSONArray("notices").length() >= 1);
        }
    }

    @Test
    public void wave3Bug22CorruptUtf8WorkspaceProtectedOverJni() throws Exception {
        String dir = tempDir().getAbsolutePath();
        JSONObject opened = new JSONObject(NoticasCore.nativeOpenLocal(dir, true));
        assertTrue(opened.getBoolean("ok"));
        File wsFile = new File(dir, "workspace.json");
        assertTrue(wsFile.exists());

        byte[] invalidUtf8 = new byte[]{(byte) 0xff, (byte) 0xfe, 0x00, (byte) 0x80};
        Files.write(wsFile.toPath(), invalidUtf8);

        JSONObject afterCorrupt = new JSONObject(NoticasCore.nativeOpenLocal(dir, true));
        assertTrue(afterCorrupt.getBoolean("ok"));
        assertArrayEquals("openLocal must never overwrite unreadable workspace.json", invalidUtf8, Files.readAllBytes(wsFile.toPath()));
    }

    @Test
    public void wave3Bug24SignOutWithPendingImageUploadRestoresAndUploadsOverJni() throws Exception {
        try (MockSupabaseServer cloud = new MockSupabaseServer()) {
            String url = cloud.baseUrl();
            String pk = "sb_publishable_test";
            String dir = tempDir().getAbsolutePath();
            long now = 1_800_400_000_000L;

            JSONObject su = signUpAndSignIn(dir, url, pk, "u24@noticas.test", "user-strong-pw-123");
            assertTrue(su.getBoolean("ok"));
            String taskId = su.getJSONObject("board")
                    .getJSONArray("categories").getJSONObject(0)
                    .getJSONArray("lists").getJSONObject(0)
                    .getJSONArray("tasks").getJSONObject(0).getString("id");

            byte[] jpeg = new byte[]{(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, 9, 8, 7};
            assertTrue(new JSONObject(NoticasCore.nativeAttachImage(dir, url, pk, taskId, jpeg, 64, 64, now)).getBoolean("ok"));

            // Simulate workspace sync succeeding while image storage POST returns 500 -> pending==false, waiting>0!
            AtomicBoolean failUpload = new AtomicBoolean(true);
            cloud.hooks.add((ex, actor, method, path, q, body) -> {
                if (failUpload.get() && "POST".equals(method) && path.startsWith("/storage/v1/object/noticas-images/")) {
                    MockSupabaseServer.sendJson(ex, 500, "{\"message\":\"storage outage\"}");
                    return true;
                }
                return false;
            });

            JSONObject synced = new JSONObject(NoticasCore.nativeSync(dir, url, pk));
            assertTrue(synced.getBoolean("ok"));
            assertTrue("Queued image upload keeps hasPendingSync true", synced.getBoolean("hasPendingSync"));
            assertTrue(cloud.storage.isEmpty());

            // Sign out, clear 500 hook, sign back in -> image_uploads.json is restored & image uploaded!
            failUpload.set(false);
            assertTrue(new JSONObject(NoticasCore.nativeSignOut(dir, url, pk)).getBoolean("ok"));
            JSONObject reIn = new JSONObject(NoticasCore.nativeSignIn(dir, url, pk, "u24@noticas.test", "user-strong-pw-123"));
            assertTrue(reIn.getBoolean("ok"));
            assertFalse("Uploaded after sign-in", cloud.storage.isEmpty());
            assertFalse("Pending upload cleared after sign-in sync", reIn.getBoolean("hasPendingSync"));
        }
    }

    @Test
    public void wave3Bug25And27BackupFetchesUncachedSharedImageAndUnconfirmedSkipsTidyOverJni() throws Exception {
        try (MockSupabaseServer cloud = new MockSupabaseServer()) {
            String url = cloud.baseUrl();
            String pk = "sb_publishable_test";
            String aliceDir = tempDir().getAbsolutePath();
            String bobDir = tempDir().getAbsolutePath();
            long now = 1_800_500_000_000L;

            JSONObject aliceUp = signUpAndSignIn(aliceDir, url, pk, "a25@noticas.test", "alice-strong-pw-123");
            signUpAndSignIn(bobDir, url, pk, "b25@noticas.test", "bob-strong-pw-123");
            String aliceListId = aliceUp.getJSONObject("board")
                    .getJSONArray("categories").getJSONObject(0)
                    .getJSONArray("lists").getJSONObject(0).getString("id");
            String sid = new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject().put("type", "share_list").put("listId", aliceListId)
                            .put("email", "b25@noticas.test").put("role", "editor").toString())).getString("sharedId");
            String bobListId = new JSONObject(NoticasCore.nativeShareAction(
                    bobDir, url, pk,
                    new JSONObject().put("type", "accept_offer").put("offerKind", "list").put("sharedId", sid).toString())).getString("listId");

            byte[] sharedJpeg = new byte[]{(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, 42, 43, 44, 45};
            JSONObject bobAdd = new JSONObject(NoticasCore.nativeTransition(
                    bobDir, new JSONObject().put("type", "task.add").put("listId", bobListId).put("title", "With Shared Img").toString(),
                    now));
            String bobTaskId = findTaskByTitle(findListBySharedId(bobAdd.getJSONObject("board"), sid), "With Shared Img").getString("id");
            assertTrue(new JSONObject(NoticasCore.nativeAttachImage(bobDir, url, pk, bobTaskId, sharedJpeg, 80, 60, now + 10)).getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeSync(bobDir, url, pk)).getBoolean("ok"));

            // Alice syncs to get metadata ONLY (does NOT call nativeLoadImage -> uncached locally!)
            JSONObject aliceSynced = new JSONObject(NoticasCore.nativeSync(aliceDir, url, pk));
            JSONObject imgRef = findTaskByTitle(findListBySharedId(aliceSynced.getJSONObject("board"), sid), "With Shared Img")
                    .getJSONArray("images").getJSONObject(0);
            String imgId = imgRef.getString("id");
            assertFalse("Image must not be cached locally before export", new File(aliceDir, "images/" + imgId + ".bin").exists());

            // Bug 27: export backup MUST download uncached shared-list image from `sid/` folder
            byte[] backupBytes = NoticasCore.nativeExportBackup(aliceDir, url, pk, "backup");
            assertTrue(backupBytes.length > 0);
            String dirRestore = tempDir().getAbsolutePath();
            assertTrue(new JSONObject(NoticasCore.nativeImportBackup(dirRestore, backupBytes)).getBoolean("ok"));
            byte[] restoredImg = NoticasCore.nativeLoadImage(dirRestore, "", "", "", imgRef.toString());
            assertArrayEquals("Bug 27: exported backup must include uncached shared-list image", sharedJpeg, restoredImg);

            // Bug 25: Bob adds a stale/cloud-only image + new revision on server, Alice fails single-list GET (500) ->
            // collect MUST NOT delete anything in sid's cloud folder!
            String staleCloudKey = sid + "/99999999-9999-4999-8999-999999999999";
            cloud.storage.put(staleCloudKey, new byte[]{1, 2, 3});
            cloud.storageCreatedAt.put(staleCloudKey, "2020-01-01T00:00:00Z");
            cloud.sharedLists.get(sid).put("revision", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb99");
            new File(aliceDir, "images_collected").delete();
            cloud.hooks.add((ex, actor, method, path, q, body) -> {
                if ("GET".equals(method) && "/rest/v1/noticas_shared_lists".equals(path) && q.containsKey("id")) {
                    MockSupabaseServer.sendJson(ex, 500, "{\"message\":\"list fetch failed\"}");
                    return true;
                }
                return false;
            });

            assertTrue(new JSONObject(NoticasCore.nativeSync(aliceDir, url, pk)).getBoolean("ok"));
            assertTrue("Bug 25: cloud objects for unconfirmed shared list must not be deleted",
                    cloud.storageDeletes.stream().noneMatch(k -> k.startsWith(sid + "/")));
            assertTrue(cloud.storage.containsKey(staleCloudKey));
        }
    }

    @Test
    public void wave3Bug26SignOutClearsConflictAndScopesPerAccountOverJni() throws Exception {
        try (MockSupabaseServer cloud = new MockSupabaseServer()) {
            String url = cloud.baseUrl();
            String pk = "sb_publishable_test";
            String dev1 = tempDir().getAbsolutePath();
            String dev2 = tempDir().getAbsolutePath();
            long now = 1_800_600_000_000L;

            JSONObject up1 = signUpAndSignIn(dev1, url, pk, "a26@noticas.test", "alice-strong-pw-123");
            assertTrue(new JSONObject(NoticasCore.nativeSync(dev1, url, pk)).getBoolean("ok"));
            JSONObject in2 = new JSONObject(NoticasCore.nativeSignIn(dev2, url, pk, "a26@noticas.test", "alice-strong-pw-123"));
            assertTrue(in2.getBoolean("ok"));

            String taskId = up1.getJSONObject("board")
                    .getJSONArray("categories").getJSONObject(0)
                    .getJSONArray("lists").getJSONObject(0)
                    .getJSONArray("tasks").getJSONObject(0).getString("id");
            assertTrue(new JSONObject(NoticasCore.nativeTransition(
                    dev2, new JSONObject().put("type", "task.edit").put("id", taskId).put("title", "Dev2 Edit").toString(), now + 10)).getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeSync(dev2, url, pk)).getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeTransition(
                    dev1, new JSONObject().put("type", "task.edit").put("id", taskId).put("title", "Dev1 Edit").toString(), now + 20)).getBoolean("ok"));

            JSONObject conflicted = new JSONObject(NoticasCore.nativeSync(dev1, url, pk));
            assertEquals("conflict", conflicted.getString("syncStatus"));
            assertFalse(conflicted.isNull("conflict"));

            // Sign out dev1 and sign into another account in dev1 -> conflict must NOT persist or leak
            assertTrue(new JSONObject(NoticasCore.nativeSignOut(dev1, url, pk)).getBoolean("ok"));
            JSONObject bobIn = signUpAndSignIn(dev1, url, pk, "b26@noticas.test", "bob-strong-pw-123");
            assertTrue(bobIn.getBoolean("ok"));
            assertTrue(bobIn.isNull("conflict"));
        }
    }

    @Test
    public void keystoreWrappingRetainsDeviceKeyAcrossSignOutAndClearsOnAccountDeleteOverJni() throws Exception {
        try (MockSupabaseServer cloud = new MockSupabaseServer()) {
            String url = cloud.baseUrl();
            String pk = "sb_publishable_test";
            File dir = tempDir();
            String path = dir.getAbsolutePath();

            JSONObject signedUp = signUpAndSignIn(path, url, pk, "ks@noticas.test", "keystore-strong-pw-123");
            assertTrue(signedUp.getBoolean("ok"));
            assertTrue(signedUp.getBoolean("signedIn"));

            // account.json must store Keystore-wrapped key ("ks1.…") and never plaintext workspace_key_b64.
            File accountFile = new File(dir, "account.json");
            assertTrue(accountFile.exists());
            String accountRaw = new String(Files.readAllBytes(accountFile.toPath()), java.nio.charset.StandardCharsets.UTF_8);
            JSONObject accountJson = new JSONObject(accountRaw);
            String uid = accountJson.getString("id");
            assertFalse("account.json must not contain plaintext workspace_key_b64", accountJson.has("workspace_key_b64"));
            assertTrue("account.json must contain ks1.-wrapped key", accountJson.optString("workspace_key_wrapped").startsWith("ks1."));

            File deviceKeyFile = new File(dir, "device-key-" + uid + ".key");
            assertTrue("per-account device key must be saved", deviceKeyFile.exists());
            assertTrue(new String(Files.readAllBytes(deviceKeyFile.toPath()), java.nio.charset.StandardCharsets.UTF_8).startsWith("ks1."));

            // Sign-out removes account.json but retains the per-account wrapped device key.
            assertTrue(new JSONObject(NoticasCore.nativeSignOut(path, url, pk)).getBoolean("ok"));
            assertFalse(accountFile.exists());
            assertTrue("device key must survive sign-out", deviceKeyFile.exists());

            // Sign back in and delete account -> per-account device key must be removed.
            assertTrue(new JSONObject(NoticasCore.nativeSignIn(path, url, pk, "ks@noticas.test", "keystore-strong-pw-123")).getBoolean("ok"));
            JSONObject deleted = new JSONObject(NoticasCore.nativeShareAction(
                    path, url, pk,
                    new JSONObject().put("type", "account_delete").put("password", "keystore-strong-pw-123").toString()));
            assertTrue(deleted.getBoolean("ok"));
            assertFalse("device key must be deleted on account deletion", deviceKeyFile.exists());
        }
    }

    @Test
    public void markdownZipExportAndGoogleTasksZipPlanAndImportWorkOverJni() throws Exception {
        File dir = tempDir();
        String path = dir.getAbsolutePath();
        JSONObject opened = new JSONObject(NoticasCore.nativeOpenLocal(path, true));
        assertTrue(opened.getBoolean("ok"));
        int initialCategories = opened.getJSONObject("board").getJSONArray("categories").length();

        // Markdown export produces a valid .zip containing .md files
        byte[] mdZip = NoticasCore.nativeExportBackup(path, "", "", "markdown");
        assertTrue("Markdown export must be a ZIP archive", mdZip.length > 4 && mdZip[0] == 'P' && mdZip[1] == 'K');
        boolean sawMarkdown = false;
        try (java.util.zip.ZipInputStream zis = new java.util.zip.ZipInputStream(new java.io.ByteArrayInputStream(mdZip))) {
            java.util.zip.ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                if (entry.getName().endsWith(".md")) sawMarkdown = true;
            }
        }
        assertTrue("Markdown ZIP must contain .md files", sawMarkdown);

        // Google Tasks Takeout .zip: plan without mutating, then import with timezone offset
        String tasksJson = new JSONObject()
                .put("kind", "tasks#taskLists")
                .put("items", new JSONArray().put(new JSONObject()
                        .put("title", "From Takeout")
                        .put("items", new JSONArray()
                                .put(new JSONObject().put("id", "t1").put("title", "Pack bag").put("status", "needsAction").put("position", "1"))
                                .put(new JSONObject().put("id", "t2").put("title", "Passport").put("status", "needsAction").put("parent", "t1").put("position", "1"))
                                .put(new JSONObject().put("id", "t3").put("title", "Booked").put("status", "completed").put("completed", "2026-11-01T10:00:00Z").put("position", "2")))))
                .toString();
        java.io.ByteArrayOutputStream baos = new java.io.ByteArrayOutputStream();
        try (java.util.zip.ZipOutputStream zos = new java.util.zip.ZipOutputStream(baos)) {
            zos.putNextEntry(new java.util.zip.ZipEntry("Takeout/Tasks/Tasks.json"));
            zos.write(tasksJson.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            zos.closeEntry();
        }
        byte[] takeoutZip = baos.toByteArray();

        JSONObject plan = new JSONObject(NoticasCore.nativePlanGoogleTasks(path, takeoutZip, 0));
        assertTrue(plan.getBoolean("ok"));
        assertEquals(1, plan.getInt("lists"));
        assertEquals(3, plan.getInt("tasks"));
        assertEquals(1, plan.getInt("completed"));
        assertEquals(0, plan.getInt("leftOut"));

        // Plan must not have mutated the workspace
        JSONObject stillBefore = new JSONObject(NoticasCore.nativeOpenLocal(path, true));
        assertEquals(initialCategories, stillBefore.getJSONObject("board").getJSONArray("categories").length());

        // Import adds the Google Tasks category
        JSONObject imported = new JSONObject(NoticasCore.nativeImportGoogleTasksWithTz(path, takeoutZip, 0));
        assertTrue(imported.getBoolean("ok"));
        assertEquals(initialCategories + 1, imported.getJSONObject("board").getJSONArray("categories").length());
    }

    @Test
    public void moveListToCategoryStaysInCategoryAndUndoRestoresOriginalPosition() throws Exception {
        String path = tempDir().getAbsolutePath();
        long now = 1_800_000_000_000L;

        JSONObject opened = new JSONObject(NoticasCore.nativeOpenLocal(path, true));
        assertTrue(opened.getBoolean("ok"));
        JSONObject boardBefore = opened.getJSONObject("board");
        JSONArray catsBefore = boardBefore.getJSONArray("categories");
        JSONObject fromCat = catsBefore.getJSONObject(0);
        JSONObject toCat = catsBefore.getJSONObject(1);
        String fromCatId = fromCat.getString("id");
        String toCatId = toCat.getString("id");

        JSONObject withThird = new JSONObject(NoticasCore.nativeTransition(
                path,
                new JSONObject().put("type", "list.add").put("categoryId", fromCatId).put("name", "Extra").toString(),
                now));
        assertTrue(withThird.optString("error"), withThird.getBoolean("ok"));
        JSONArray fromListsBefore = withThird.getJSONObject("board")
                .getJSONArray("categories").getJSONObject(0).getJSONArray("lists");
        assertTrue(fromListsBefore.length() >= 3);
        List<String> expectedOrder = new ArrayList<>();
        for (int i = 0; i < fromListsBefore.length(); i++) {
            expectedOrder.add(fromListsBefore.getJSONObject(i).getString("id"));
        }

        // Move the first list (index 0) and then undo: stays in original category, and undo returns to original index.
        for (int moveIndex : new int[]{0, 1}) {
            JSONObject currentBoard = new JSONObject(NoticasCore.nativeOpenLocal(path, true)).getJSONObject("board");
            String listId = expectedOrder.get(moveIndex);
            JSONObject moveAction = MainActivity.buildMoveListToCategoryAction(listId, toCatId);
            assertFalse(moveAction.optBoolean("selectDestination"));
            JSONObject undoAction = MainActivity.buildUndoListMoveAction(currentBoard, moveAction);
            assertNotNull(undoAction);
            assertEquals(moveIndex, undoAction.getInt("index"));
            assertTrue(undoAction.getBoolean("selectDestination"));

            JSONObject moved = new JSONObject(NoticasCore.nativeTransition(path, moveAction.toString(), now));
            assertTrue(moved.optString("error"), moved.getBoolean("ok"));
            JSONObject movedBoard = moved.getJSONObject("board");
            assertEquals(fromCatId, movedBoard.getString("selectedId"));

            JSONObject undone = new JSONObject(NoticasCore.nativeTransition(path, undoAction.toString(), now + 500));
            assertTrue(undone.optString("error"), undone.getBoolean("ok"));
            JSONObject undoneBoard = undone.getJSONObject("board");
            assertEquals(fromCatId, undoneBoard.getString("selectedId"));

            JSONArray restoredLists = undoneBoard.getJSONArray("categories").getJSONObject(0).getJSONArray("lists");
            List<String> actualOrder = new ArrayList<>();
            for (int i = 0; i < restoredLists.length(); i++) {
                actualOrder.add(restoredLists.getJSONObject(i).getString("id"));
            }
            assertEquals(expectedOrder, actualOrder);
        }
    }

    @Test
    public void multiRoundSyncResolveMergePreservesDeviceContainerAndSavesBothRecoveryCopiesOverJni() throws Exception {
        try (MockSupabaseServer cloud = new MockSupabaseServer()) {
            String url = cloud.baseUrl();
            String pk = "sb_publishable_test";
            String dev1 = tempDir().getAbsolutePath();
            String dev2 = tempDir().getAbsolutePath();
            long now = 1_801_000_000_000L;

            JSONObject up1 = signUpAndSignIn(dev1, url, pk, "merge2r@noticas.test", "alice-strong-pw-123");
            assertTrue(up1.getBoolean("ok"));
            JSONObject cat0 = up1.getJSONObject("board").getJSONArray("categories").getJSONObject(0);
            String catId = cat0.getString("id");
            JSONObject list1 = cat0.getJSONArray("lists").getJSONObject(0);
            String list1Id = list1.getString("id");
            String task1Id = list1.getJSONArray("tasks").getJSONObject(0).getString("id");

            // Add a second list with a task so container deletion on list1 + field conflict on list2 trigger 2 rounds
            JSONObject addList2 = new JSONObject(NoticasCore.nativeTransition(
                    dev1,
                    new JSONObject().put("type", "list.add").put("categoryId", catId).put("name", "Second List").toString(),
                    now + 10));
            assertTrue(addList2.getBoolean("ok"));
            String list2Id = findListByName(addList2.getJSONObject("board"), "Second List").getString("id");
            JSONObject addTask2 = new JSONObject(NoticasCore.nativeTransition(
                    dev1,
                    new JSONObject().put("type", "task.add").put("listId", list2Id).put("title", "Second List Original").toString(),
                    now + 20));
            assertTrue(addTask2.getBoolean("ok"));
            String task2Id = findTaskByTitle(findListByName(addTask2.getJSONObject("board"), "Second List"), "Second List Original").getString("id");
            assertTrue(new JSONObject(NoticasCore.nativeSync(dev1, url, pk)).getBoolean("ok"));

            // dev2 signs in to the synced base, deletes list1, and edits task2 in list2
            JSONObject in2 = new JSONObject(NoticasCore.nativeSignIn(dev2, url, pk, "merge2r@noticas.test", "alice-strong-pw-123"));
            assertTrue(in2.getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeTransition(
                    dev2,
                    new JSONObject().put("type", "list.delete").put("id", list1Id).toString(),
                    now + 30)).getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeTransition(
                    dev2,
                    new JSONObject().put("type", "task.edit").put("id", task2Id).put("title", "Cloud Second Title").toString(),
                    now + 40)).getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeSync(dev2, url, pk)).getBoolean("ok"));

            // dev1 concurrently modifies task1 inside list1 AND edits task2's title in list2
            assertTrue(new JSONObject(NoticasCore.nativeTransition(
                    dev1,
                    new JSONObject().put("type", "task.edit").put("id", task1Id).put("title", "Device First Title").toString(),
                    now + 50)).getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeTransition(
                    dev1,
                    new JSONObject().put("type", "task.edit").put("id", task2Id).put("title", "Device Second Title").toString(),
                    now + 60)).getBoolean("ok"));

            // Syncing dev1 enters Round 1: container deletion conflict `delete:<list1Id>`
            JSONObject round1 = new JSONObject(NoticasCore.nativeSync(dev1, url, pk));
            assertEquals("conflict", round1.getString("syncStatus"));
            JSONArray round1Issues = round1.getJSONObject("conflict").getJSONArray("issues");
            assertEquals(1, round1Issues.length());
            String containerIssueId = "delete:" + list1Id;
            assertEquals(containerIssueId, round1Issues.getJSONObject(0).getString("id"));

            // Resolve Round 1 container conflict to "device" -> advances to Round 2 (item title conflict on task2)
            JSONObject round2 = new JSONObject(NoticasCore.nativeTransition(
                    dev1,
                    new JSONObject()
                            .put("type", "sync.resolveMerge")
                            .put("choices", new JSONObject().put(containerIssueId, "device"))
                            .toString(),
                    now + 70));
            assertTrue(round2.getBoolean("ok"));
            assertEquals("conflict", round2.getString("syncStatus"));
            JSONArray round2Issues = round2.getJSONObject("conflict").getJSONArray("issues");
            assertTrue("Round 2 must present remaining field conflict", round2Issues.length() >= 1);
            String fieldIssueId = round2Issues.getJSONObject(0).getString("id");

            // Resolve Round 2 field conflict to "cloud" -> completes merge and saves BOTH recovery copies
            JSONObject resolved = new JSONObject(NoticasCore.nativeTransition(
                    dev1,
                    new JSONObject()
                            .put("type", "sync.resolveMerge")
                            .put("choices", new JSONObject().put(fieldIssueId, "cloud"))
                            .toString(),
                    now + 80));
            assertTrue(resolved.getBoolean("ok"));
            assertEquals("pending", resolved.getString("syncStatus"));
            assertTrue(resolved.isNull("conflict"));

            // Both device's kept list1 edit and cloud's chosen list2 edit are present on the merged board
            JSONObject mergedBoard = resolved.getJSONObject("board");
            JSONObject keptList1 = findListByName(mergedBoard, list1.getString("name"));
            assertNotNull("Device list1 must survive after choosing device on delete:<list1Id>", keptList1);
            assertTrue(taskTitles(keptList1).contains("Device First Title"));
            JSONObject mergedList2 = findListByName(mergedBoard, "Second List");
            assertNotNull(mergedList2);
            assertTrue(taskTitles(mergedList2).contains("Cloud Second Title"));

            // Both device and cloud recovery copies must be saved
            JSONArray recoveries = resolved.getJSONArray("recoveries");
            assertEquals(2, recoveries.length());
            boolean sawDeviceCopy = false;
            boolean sawCloudCopy = false;
            for (int i = 0; i < recoveries.length(); i++) {
                JSONObject rec = recoveries.getJSONObject(i);
                String side = rec.optString("side");
                if ("device".equals(side)) sawDeviceCopy = true;
                if ("cloud".equals(side)) sawCloudCopy = true;
                assertEquals("conflict-merge", rec.optString("reason"));
            }
            assertTrue("Device recovery copy must be saved", sawDeviceCopy);
            assertTrue("Cloud recovery copy must be saved", sawCloudCopy);

            JSONObject finalSync = new JSONObject(NoticasCore.nativeSync(dev1, url, pk));
            assertEquals("synced", finalSync.getString("syncStatus"));
        }
    }

    @Test
    public void syncResolveDiffsCombinesTwoWayPerItemChoicesWhenBaseIsAbsentOverJni() throws Exception {
        try (MockSupabaseServer cloud = new MockSupabaseServer()) {
            String url = cloud.baseUrl();
            String pk = "sb_publishable_test";
            File dev1Dir = tempDir();
            String dev1 = dev1Dir.getAbsolutePath();
            String dev2 = tempDir().getAbsolutePath();
            long now = 1_801_100_000_000L;

            JSONObject up1 = signUpAndSignIn(dev1, url, pk, "diffs2w@noticas.test", "alice-strong-pw-123");
            String listId = up1.getJSONObject("board")
                    .getJSONArray("categories").getJSONObject(0)
                    .getJSONArray("lists").getJSONObject(0).getString("id");
            assertTrue(new JSONObject(NoticasCore.nativeTransition(
                    dev1,
                    new JSONObject().put("type", "task.add").put("listId", listId).put("title", "Alpha Original").toString(),
                    now + 10)).getBoolean("ok"));
            JSONObject afterBeta = new JSONObject(NoticasCore.nativeTransition(
                    dev1,
                    new JSONObject().put("type", "task.add").put("listId", listId).put("title", "Beta Original").toString(),
                    now + 20));
            assertTrue(afterBeta.getBoolean("ok"));
            JSONObject baseList = afterBeta.getJSONObject("board")
                    .getJSONArray("categories").getJSONObject(0)
                    .getJSONArray("lists").getJSONObject(0);
            String alphaId = findTaskByTitle(baseList, "Alpha Original").getString("id");
            String betaId = findTaskByTitle(baseList, "Beta Original").getString("id");
            assertTrue(new JSONObject(NoticasCore.nativeSync(dev1, url, pk)).getBoolean("ok"));

            // dev2 edits both tasks and syncs to cloud
            assertTrue(new JSONObject(NoticasCore.nativeSignIn(dev2, url, pk, "diffs2w@noticas.test", "alice-strong-pw-123")).getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeTransition(
                    dev2,
                    new JSONObject().put("type", "task.edit").put("id", alphaId).put("title", "Alpha Cloud").toString(),
                    now + 30)).getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeTransition(
                    dev2,
                    new JSONObject().put("type", "task.edit").put("id", betaId).put("title", "Beta Cloud").toString(),
                    now + 40)).getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeSync(dev2, url, pk)).getBoolean("ok"));

            // dev1 edits both tasks offline, then loses its merge `base` snapshot
            assertTrue(new JSONObject(NoticasCore.nativeTransition(
                    dev1,
                    new JSONObject().put("type", "task.edit").put("id", alphaId).put("title", "Alpha Device").toString(),
                    now + 50)).getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeTransition(
                    dev1,
                    new JSONObject().put("type", "task.edit").put("id", betaId).put("title", "Beta Device").toString(),
                    now + 60)).getBoolean("ok"));

            File wsFile = new File(dev1Dir, "workspace.json");
            JSONObject rawStore = new JSONObject(new String(Files.readAllBytes(wsFile.toPath()), java.nio.charset.StandardCharsets.UTF_8));
            rawStore.remove("base");
            Files.write(wsFile.toPath(), rawStore.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
            new File(dev1Dir, "sync_base.json").delete();

            // Sync without `base` surfaces a 2-way conflict with `differences` (and `issues == null`)
            JSONObject conflicted = new JSONObject(NoticasCore.nativeSync(dev1, url, pk));
            assertEquals("conflict", conflicted.getString("syncStatus"));
            JSONObject conflictObj = conflicted.getJSONObject("conflict");
            assertTrue("2-way conflict without base must not have 3-way issues", conflictObj.isNull("issues"));
            JSONArray diffs = conflictObj.getJSONArray("differences");
            assertTrue("Expected at least 2 item differences, got " + diffs, diffs.length() >= 2);

            // Resolve per-item via sync.resolveDiffs: keep device for Alpha and cloud for Beta
            JSONObject resolved = new JSONObject(NoticasCore.nativeTransition(
                    dev1,
                    new JSONObject()
                            .put("type", "sync.resolveDiffs")
                            .put("choices", new JSONObject()
                                    .put("task:" + alphaId, "device")
                                    .put("task:" + betaId, "cloud"))
                            .toString(),
                    now + 70));
            assertTrue(resolved.optString("error"), resolved.getBoolean("ok"));
            assertEquals("pending", resolved.getString("syncStatus"));
            assertTrue(resolved.isNull("conflict"));

            JSONObject mergedList = resolved.getJSONObject("board")
                    .getJSONArray("categories").getJSONObject(0)
                    .getJSONArray("lists").getJSONObject(0);
            List<String> titles = taskTitles(mergedList);
            assertTrue("Alpha must take device choice: " + titles, titles.contains("Alpha Device"));
            assertTrue("Beta must take cloud choice: " + titles, titles.contains("Beta Cloud"));
            assertEquals(2, resolved.getJSONArray("recoveries").length());
        }
    }

    @Test
    public void cloudGenerationRollbackTriggersOlderConflictOverJni() throws Exception {
        try (MockSupabaseServer cloud = new MockSupabaseServer()) {
            String url = cloud.baseUrl();
            String pk = "sb_publishable_test";
            String dev = tempDir().getAbsolutePath();
            long now = 1_801_200_000_000L;

            JSONObject signedIn = signUpAndSignIn(dev, url, pk, "rollback@noticas.test", "alice-strong-pw-123");
            assertTrue(signedIn.getBoolean("ok"));
            String accountId = signedIn.getString("accountId");
            String listId = signedIn.getJSONObject("board")
                    .getJSONArray("categories").getJSONObject(0)
                    .getJSONArray("lists").getJSONObject(0).getString("id");

            // Capture generation 1 snapshot on the server
            JSONObject gen1Row = new JSONObject(cloud.workspaces.get(accountId).toString());

            // Advance device + server to generation 2
            assertTrue(new JSONObject(NoticasCore.nativeTransition(
                    dev,
                    new JSONObject().put("type", "task.add").put("listId", listId).put("title", "Newer Gen2 Task").toString(),
                    now + 10)).getBoolean("ok"));
            JSONObject syncedGen2 = new JSONObject(NoticasCore.nativeSync(dev, url, pk));
            assertEquals("synced", syncedGen2.getString("syncStatus"));

            // Roll server workspace row back to older generation 1 snapshot (different revision, cgen < store.generation)
            cloud.workspaces.put(accountId, gen1Row);

            JSONObject afterRollback = new JSONObject(NoticasCore.nativeSync(dev, url, pk));
            assertTrue(afterRollback.getBoolean("ok"));
            assertEquals("conflict", afterRollback.getString("syncStatus"));
            JSONObject conflict = afterRollback.getJSONObject("conflict");
            assertTrue("Rollback must flag conflict.older == true", conflict.getBoolean("older"));

            // Newer local task must not have been overwritten by the older cloud snapshot
            JSONObject currentList = afterRollback.getJSONObject("board")
                    .getJSONArray("categories").getJSONObject(0)
                    .getJSONArray("lists").getJSONObject(0);
            assertTrue(taskTitles(currentList).contains("Newer Gen2 Task"));
        }
    }

    @Test
    public void googleKeepZipPlanStoreImageAndImportRoundTripsNotesChecklistsAndImagesOverJni() throws Exception {
        String path = tempDir().getAbsolutePath();
        JSONObject opened = new JSONObject(NoticasCore.nativeOpenLocal(path, true));
        assertTrue(opened.getBoolean("ok"));
        int initialCategories = opened.getJSONObject("board").getJSONArray("categories").length();

        byte[] jpegBytes = new byte[]{(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, 11, 22, 33, 44, 55};
        String keepNoteJson = new JSONObject()
                .put("title", "Trip Note")
                .put("textContent", "Flight departs at 09:00")
                .put("isTrashed", false)
                .put("isArchived", false)
                .put("isPinned", true)
                .put("userEditedTimestampUsec", 1_760_000_000_000_000L)
                .put("labels", new JSONArray().put(new JSONObject().put("name", "Travel")))
                .put("attachments", new JSONArray().put(new JSONObject()
                        .put("filePath", "boarding.jpg")
                        .put("mimetype", "image/jpeg")))
                .toString();
        String keepChecklistJson = new JSONObject()
                .put("title", "Packing")
                .put("isTrashed", false)
                .put("isArchived", false)
                .put("isPinned", false)
                .put("userEditedTimestampUsec", 1_760_000_001_000_000L)
                .put("labels", new JSONArray().put(new JSONObject().put("name", "Travel")))
                .put("listContent", new JSONArray()
                        .put(new JSONObject().put("text", "Charger").put("isChecked", false))
                        .put(new JSONObject().put("text", "Tickets").put("isChecked", true)))
                .toString();

        java.io.ByteArrayOutputStream baos = new java.io.ByteArrayOutputStream();
        try (java.util.zip.ZipOutputStream zos = new java.util.zip.ZipOutputStream(baos)) {
            zos.putNextEntry(new java.util.zip.ZipEntry("Takeout/Keep/Trip Note.json"));
            zos.write(keepNoteJson.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            zos.closeEntry();

            zos.putNextEntry(new java.util.zip.ZipEntry("Takeout/Keep/Packing.json"));
            zos.write(keepChecklistJson.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            zos.closeEntry();

            zos.putNextEntry(new java.util.zip.ZipEntry("Takeout/Keep/boarding.jpg"));
            zos.write(jpegBytes);
            zos.closeEntry();
        }
        byte[] keepZip = baos.toByteArray();

        // 1. Plan preview without mutating workspace
        JSONObject plan = new JSONObject(NoticasCore.nativePlanGoogleKeep(path, keepZip));
        assertTrue(plan.optString("error"), plan.getBoolean("ok"));
        assertEquals(1, plan.getInt("lists"));
        assertEquals(1, plan.getInt("notes"));
        assertEquals(3, plan.getInt("tasks"));
        assertEquals(1, plan.getInt("completed"));
        assertEquals(1, plan.getInt("images"));
        assertEquals(0, plan.getInt("leftOut"));
        JSONArray imageEntries = plan.getJSONArray("imageEntries");
        assertEquals(1, imageEntries.length());
        String zipImageEntry = imageEntries.getString(0);
        assertEquals("Takeout/Keep/boarding.jpg", zipImageEntry);

        // 2. Store encrypted image via nativeStoreImage
        JSONObject storedRes = new JSONObject(NoticasCore.nativeStoreImage(path, jpegBytes, 120, 90));
        assertTrue(storedRes.optString("error"), storedRes.getBoolean("ok"));
        JSONObject storedRef = storedRes.getJSONObject("image");

        // 3. Import Google Keep ZIP with stored image mapping
        JSONObject storedMap = new JSONObject().put(zipImageEntry, storedRef);
        JSONObject imported = new JSONObject(NoticasCore.nativeImportGoogleKeep(path, keepZip, storedMap.toString()));
        assertTrue(imported.optString("error"), imported.getBoolean("ok"));
        JSONObject board = imported.getJSONObject("board");
        assertEquals(initialCategories + 1, board.getJSONArray("categories").length());

        JSONObject travelList = findListByName(board, "Travel");
        assertNotNull("Travel label must map to Travel list", travelList);
        JSONObject tripNote = findTaskByTitle(travelList, "Trip Note");
        assertEquals("note", tripNote.optString("kind"));
        assertEquals("Flight departs at 09:00", tripNote.optString("details"));
        JSONArray noteImages = tripNote.getJSONArray("images");
        assertEquals(1, noteImages.length());
        assertArrayEquals(
                jpegBytes,
                NoticasCore.nativeLoadImage(path, "", "", "", noteImages.getJSONObject(0).toString()));

        JSONObject packingParent = findTaskByTitle(travelList, "Packing");
        JSONObject ticketsItem = findTaskByTitle(travelList, "Tickets");
        assertEquals(packingParent.getString("id"), ticketsItem.optString("parentId"));
        assertTrue(ticketsItem.getBoolean("done"));
    }

    @Test
    public void expiredAccessTokenAutoRefreshesAndRetriesDuringNativeShareActionOverJni() throws Exception {
        try (MockSupabaseServer cloud = new MockSupabaseServer()) {
            String url = cloud.baseUrl();
            String pk = "sb_publishable_test";
            String aliceDir = tempDir().getAbsolutePath();
            String bobDir = tempDir().getAbsolutePath();

            JSONObject aliceIn = signUpAndSignIn(aliceDir, url, pk, "a401@noticas.test", "alice-strong-pw-123");
            JSONObject bobIn = signUpAndSignIn(bobDir, url, pk, "b401@noticas.test", "bob-strong-pw-123");
            String aliceId = aliceIn.getString("accountId");
            String bobId = bobIn.getString("accountId");
            String aliceListId = aliceIn.getJSONObject("board")
                    .getJSONArray("categories").getJSONObject(0)
                    .getJSONArray("lists").getJSONObject(0).getString("id");

            // 1. Expire Alice's access token on server while local expires_at is still in the future ->
            // share_list receives HTTP 401 {"message":"Unauthorized"}, auto-refreshes token, and succeeds!
            cloud.expireAccessTokensForAccount(aliceId);
            JSONObject shareRes = new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject()
                            .put("type", "share_list")
                            .put("listId", aliceListId)
                            .put("email", "b401@noticas.test")
                            .put("role", "editor")
                            .toString()));
            assertTrue("share_list must auto-refresh on 401: " + shareRes, shareRes.getBoolean("ok"));
            String sid = shareRes.getString("sharedId");

            // 2. Expire Bob's access token -> offers and accept_offer must also auto-refresh on 401 (never swallow 401 into empty offers!)
            cloud.expireAccessTokensForAccount(bobId);
            JSONObject offersRes = new JSONObject(NoticasCore.nativeShareAction(
                    bobDir, url, pk,
                    new JSONObject().put("type", "offers").toString()));
            assertTrue("offers must auto-refresh on 401: " + offersRes, offersRes.getBoolean("ok"));
            assertEquals(1, offersRes.getJSONArray("listOffers").length());

            cloud.expireAccessTokensForAccount(bobId);
            JSONObject acceptRes = new JSONObject(NoticasCore.nativeShareAction(
                    bobDir, url, pk,
                    new JSONObject()
                            .put("type", "accept_offer")
                            .put("offerKind", "list")
                            .put("sharedId", sid)
                            .toString()));
            assertTrue("accept_offer must auto-refresh on 401: " + acceptRes, acceptRes.getBoolean("ok"));

            // 3. Expire Alice's rotated access token again -> account actions via nativeShareAction also auto-refresh on 401!
            cloud.expireAccessTokensForAccount(aliceId);
            JSONObject nameRes = new JSONObject(NoticasCore.nativeShareAction(
                    aliceDir, url, pk,
                    new JSONObject()
                            .put("type", "account_set_name")
                            .put("name", "Alice Refreshed")
                            .toString()));
            assertTrue("account_set_name must auto-refresh on 401: " + nameRes, nameRes.getBoolean("ok"));
            assertEquals("Alice Refreshed", nameRes.optString("accountName"));
        }
    }

    @Test
    public void localModeLifecycleAndAutoMergeOnSignIn() throws Exception {
        try (MockSupabaseServer cloud = new MockSupabaseServer()) {
            String url = cloud.baseUrl();
            String pk = "test-anon-key";
            String email = "local-merge@noticas.test";
            String password = "local-merge-strong-pw-123";
            long now = 1_800_000_000_000L;

            // 1. Seed an existing cloud account on device A with a cloud task.
            String devA = tempDir().getAbsolutePath();
            JSONObject inA = signUpAndSignIn(devA, url, pk, email, password);
            assertTrue(inA.getBoolean("ok"));
            assertTrue(inA.getBoolean("signedIn"));
            String cloudListId = inA.getJSONObject("board")
                    .getJSONArray("categories").getJSONObject(0)
                    .getJSONArray("lists").getJSONObject(0).getString("id");
            JSONObject addCloud = new JSONObject(NoticasCore.nativeTransition(
                    devA,
                    new JSONObject().put("type", "task.add").put("listId", cloudListId)
                            .put("title", "Cloud existing task").toString(),
                    now));
            assertTrue(addCloud.getBoolean("ok"));
            assertTrue(new JSONObject(NoticasCore.nativeSync(devA, url, pk)).getBoolean("ok"));

            // 2. Device B enters local mode, adds 3 items, clears local data.
            String devB = tempDir().getAbsolutePath();
            JSONObject loggedOut = new JSONObject(NoticasCore.nativeOpenLocal(devB, false));
            assertTrue(loggedOut.getBoolean("ok"));
            assertFalse(loggedOut.getBoolean("signedIn"));
            assertFalse(loggedOut.optBoolean("localMode", false));

            JSONObject localOpen = new JSONObject(NoticasCore.nativeEnableLocalMode(devB));
            assertTrue(localOpen.getBoolean("ok"));
            assertFalse(localOpen.getBoolean("signedIn"));
            assertTrue(localOpen.getBoolean("localMode"));
            assertEquals(0, localOpen.getInt("localOwnItemCount"));
            assertFalse(localOpen.getBoolean("hasLocalUserContent"));

            String localListId = localOpen.getJSONObject("board")
                    .getJSONArray("categories").getJSONObject(0)
                    .getJSONArray("lists").getJSONObject(0).getString("id");
            for (int i = 1; i <= 3; i++) {
                JSONObject added = new JSONObject(NoticasCore.nativeTransition(
                        devB,
                        new JSONObject().put("type", "task.add").put("listId", localListId)
                                .put("title", "Temp local " + i).toString(),
                        now + i));
                assertEquals(i, added.getInt("localOwnItemCount"));
                assertTrue(added.getBoolean("hasLocalUserContent"));
            }

            JSONObject cleared = new JSONObject(NoticasCore.nativeClearLocalMode(devB));
            assertTrue(cleared.getBoolean("ok"));
            assertFalse(cleared.getBoolean("signedIn"));
            assertFalse(cleared.getBoolean("localMode"));

            // 3. Re-enter local mode, add a task + non-starter image, fail sign-in (keeps local intact), then sign in.
            JSONObject local2 = new JSONObject(NoticasCore.nativeEnableLocalMode(devB));
            String localList2 = local2.getJSONObject("board")
                    .getJSONArray("categories").getJSONObject(0)
                    .getJSONArray("lists").getJSONObject(0).getString("id");
            JSONObject added2 = new JSONObject(NoticasCore.nativeTransition(
                    devB,
                    new JSONObject().put("type", "task.add").put("listId", localList2)
                            .put("title", "Local task to merge").toString(),
                    now + 10));
            assertTrue(added2.getBoolean("ok"));
            JSONObject localTask = findTaskByTitle(
                    added2.getJSONObject("board").getJSONArray("categories").getJSONObject(0)
                            .getJSONArray("lists").getJSONObject(0),
                    "Local task to merge");
            byte[] jpeg = new byte[]{(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, (byte) 0xD9, 1, 2, 3, 4};
            JSONObject attached = new JSONObject(NoticasCore.nativeAttachImage(
                    devB, "", "", localTask.getString("id"), jpeg, 16, 16, now + 11));
            assertTrue(attached.getBoolean("ok"));
            JSONObject attachedTask = findTaskByTitle(
                    attached.getJSONObject("board").getJSONArray("categories").getJSONObject(0)
                            .getJSONArray("lists").getJSONObject(0),
                    "Local task to merge");
            JSONObject imgRef = attachedTask.getJSONArray("images").getJSONObject(0);
            assertTrue("Local image bytes should be reported on board response",
                    attached.optLong("localImageBytes", 0L) > 0L);
            JSONObject localUsage = new JSONObject(NoticasCore.nativeImageUsage(devB, "", ""));
            assertTrue("nativeImageUsage should work in local mode", localUsage.getBoolean("ok"));
            assertEquals(attached.optLong("localImageBytes"), localUsage.getLong("used"));

            // Wrong password must keep local mode and data intact.
            JSONObject badIn = new JSONObject(NoticasCore.nativeSignIn(devB, url, pk, email, "wrong-password-123"));
            assertFalse(badIn.getBoolean("ok"));
            JSONObject stillLocal = new JSONObject(NoticasCore.nativeOpenLocal(devB, false));
            assertTrue(stillLocal.getBoolean("localMode"));
            assertTrue(stillLocal.getBoolean("hasLocalUserContent"));

            // Real sign-in merges pruned local edits + uploads local image into existing cloud account.
            JSONObject mergedIn = new JSONObject(NoticasCore.nativeSignIn(devB, url, pk, email, password));
            assertTrue(mergedIn.optString("error"), mergedIn.getBoolean("ok"));
            assertTrue(mergedIn.getBoolean("signedIn"));
            assertFalse(mergedIn.optBoolean("localMode", false));

            // Device A syncs and sees both the cloud task, the migrated local task, and can download the migrated image!
            JSONObject syncedA = new JSONObject(NoticasCore.nativeSync(devA, url, pk));
            assertTrue(syncedA.getBoolean("ok"));
            String boardJsonA = syncedA.getJSONObject("board").toString();
            assertTrue("Cloud task must be preserved", boardJsonA.contains("Cloud existing task"));
            assertTrue("Local task must be merged into cloud account", boardJsonA.contains("Local task to merge"));
            byte[] downloaded = NoticasCore.nativeLoadImage(devA, url, pk, "", imgRef.toString());
            assertArrayEquals("Local non-starter image must upload to account", jpeg, downloaded);
        }
    }

    private static JSONObject signUpAndSignIn(String dir, String url, String pk, String email, String password) throws Exception {
        JSONObject up = new JSONObject(NoticasCore.nativeSignUp(dir, url, pk, email, password));
        assertTrue(up.optString("error"), up.getBoolean("ok"));
        assertFalse(up.optBoolean("signedIn", true));
        assertTrue(up.optBoolean("confirmEmail", false));
        return new JSONObject(NoticasCore.nativeSignIn(dir, url, pk, email, password));
    }

    private static JSONObject findTaskByTitle(JSONObject list, String title) throws Exception {
        JSONArray tasks = list.getJSONArray("tasks");
        for (int i = 0; i < tasks.length(); i++) {
            JSONObject t = tasks.getJSONObject(i);
            if (title.equals(t.optString("title"))) return t;
        }
        throw new AssertionError("Task not found: " + title);
    }

    private static JSONObject findCategoryBySharedId(JSONObject board, String scId) throws Exception {
        JSONArray cats = board.getJSONArray("categories");
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.getJSONObject(i);
            if (scId.equals(c.optString("sharedCategoryId"))) return c;
        }
        return null;
    }

    private static JSONObject findListByName(JSONObject board, String name) throws Exception {
        JSONArray cats = board.getJSONArray("categories");
        for (int i = 0; i < cats.length(); i++) {
            JSONObject found = findListByNameInCategory(cats.getJSONObject(i), name);
            if (found != null) return found;
        }
        return null;
    }

    private static JSONObject findListByNameInCategory(JSONObject cat, String name) throws Exception {
        if (cat == null) return null;
        JSONArray lists = cat.optJSONArray("lists");
        if (lists == null) return null;
        for (int j = 0; j < lists.length(); j++) {
            JSONObject l = lists.getJSONObject(j);
            if (name.equals(l.optString("name"))) return l;
        }
        return null;
    }
}
