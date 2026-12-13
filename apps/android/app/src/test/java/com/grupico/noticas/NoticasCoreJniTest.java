package com.grupico.noticas;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.io.File;
import java.nio.file.Files;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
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
        assertTrue(cats.length() >= 3);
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

            // 1. Sign up 3 real E2EE accounts over JNI (PBKDF2 + HKDF + P-256 ECDH/ECDSA)
            JSONObject aliceUp = new JSONObject(NoticasCore.nativeSignUp(aliceDir, url, pk, "alice@noticas.test", "alice-strong-password-1"));
            JSONObject bobUp = new JSONObject(NoticasCore.nativeSignUp(bobDir, url, pk, "bob@noticas.test", "bob-strong-password-2"));
            JSONObject carolUp = new JSONObject(NoticasCore.nativeSignUp(carolDir, url, pk, "carol@noticas.test", "carol-strong-password-3"));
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

            JSONObject aliceUp = new JSONObject(NoticasCore.nativeSignUp(aliceDir, url, pk, "alice-cat@noticas.test", "alice-strong-password-1"));
            JSONObject bobUp = new JSONObject(NoticasCore.nativeSignUp(bobDir, url, pk, "bob-cat@noticas.test", "bob-strong-password-2"));
            JSONObject carolUp = new JSONObject(NoticasCore.nativeSignUp(carolDir, url, pk, "carol-cat@noticas.test", "carol-strong-password-3"));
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

            JSONObject su = new JSONObject(NoticasCore.nativeSignUp(dir, url, pk, "elias@noticas.test", "secret-pass-123"));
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
}
