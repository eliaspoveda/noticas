package com.grupico.noticas;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.util.Collections;
import java.util.Set;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/** Which deletions Recently deleted shows, and which of them this account can delete for good. */
public final class TrashOwnershipTest {
    private static JSONObject sharedList(String sharedId, String owner) throws Exception {
        return new JSONObject().put("sharedId", sharedId).put("shared", new JSONObject().put("owner", owner));
    }

    @Test
    public void onlyOwnEntriesAndThoseOfOwnedSharedListsCanBePurged() throws Exception {
        JSONObject board = new JSONObject().put("categories", new JSONArray().put(new JSONObject().put("lists", new JSONArray()
                .put(new JSONObject().put("id", "private"))
                .put(sharedList("mine", "me"))
                .put(sharedList("theirs", "them")))));
        Set<String> owned = SettingsAndScreens.ownedSharedLists(board, "me");
        assertEquals(Collections.singleton("mine"), owned);
        assertTrue(SettingsAndScreens.canPurge(new JSONObject(), owned));
        assertTrue(SettingsAndScreens.canPurge(new JSONObject().put("shared", "mine"), owned));
        assertFalse(SettingsAndScreens.canPurge(new JSONObject().put("shared", "theirs"), owned));
        assertTrue(SettingsAndScreens.ownedSharedLists(board, "").isEmpty());
    }

    @Test
    public void deletionsInListsOthersOwnAreLeftOutExceptAReplacedText() throws Exception {
        JSONObject own = new JSONObject().put("kind", "task");
        JSONObject mine = new JSONObject().put("shared", "mine");
        JSONObject theirs = new JSONObject().put("shared", "theirs");
        JSONObject replaced = new JSONObject().put("shared", "theirs").put("replaced", new JSONObject().put("field", "title"));
        JSONObject board = new JSONObject().put("trash", new JSONArray().put(own).put(mine).put(theirs).put(replaced));
        JSONArray shown = SettingsAndScreens.shownTrash(board, Collections.singleton("mine"));
        assertEquals(3, shown.length());
        assertEquals(own, shown.get(0));
        assertEquals(mine, shown.get(1));
        assertEquals(replaced, shown.get(2));
        assertEquals(0, SettingsAndScreens.shownTrash(null, Collections.emptySet()).length());
    }
}
