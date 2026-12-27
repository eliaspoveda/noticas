package com.grupico.noticas;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

/**
 * In-memory HTTP mock Supabase backend for host-JVM JNI tests exercising real Rust E2EE
 * sign-up, workspace sync, shared lists, shared categories, key rotation, and ownership handovers.
 */
final class MockSupabaseServer implements AutoCloseable {
    static final class Account {
        final String id;
        final String email;
        final String credential;
        final JSONObject metadata;
        final String token;

        Account(String id, String email, String credential, JSONObject metadata, String token) {
            this.id = id;
            this.email = email;
            this.credential = credential;
            this.metadata = metadata;
            this.token = token;
        }
    }

    static final class Exchange {
        final String method;
        final URI uri;
        final Map<String, String> headers;
        final byte[] body;
        final OutputStream out;

        Exchange(String method, URI uri, Map<String, String> headers, byte[] body, OutputStream out) {
            this.method = method;
            this.uri = uri;
            this.headers = headers;
            this.body = body;
            this.out = out;
        }

        void writeResponse(int status, String contentType, byte[] data) throws IOException {
            String header = "HTTP/1.1 " + status + " OK\r\n"
                    + "Content-Type: " + contentType + "\r\n"
                    + "Content-Length: " + data.length + "\r\n"
                    + "Connection: close\r\n\r\n";
            out.write(header.getBytes(StandardCharsets.US_ASCII));
            out.write(data);
            out.flush();
        }
    }

    private final ServerSocket server;
    private volatile boolean running = true;
    private final Thread acceptThread;
    final Map<String, Account> accountsById = new HashMap<>();
    final Map<String, Account> accountsByEmail = new HashMap<>();
    final Map<String, Account> accountsByToken = new HashMap<>();
    final Map<String, Account> accountsByRefreshToken = new HashMap<>();
    private int refreshCounter = 0;

    final Map<String, JSONObject> workspaces = new HashMap<>();
    final Map<String, JSONObject> recoveryCodes = new HashMap<>();
    final Map<String, JSONObject> sharedLists = new HashMap<>();
    final List<JSONObject> listMembers = new ArrayList<>();
    final List<JSONObject> listInvites = new ArrayList<>();
    final Map<String, JSONObject> handoverRequests = new HashMap<>();
    final List<JSONObject> listHandovers = new ArrayList<>();

    @FunctionalInterface
    interface Hook {
        boolean handle(
                Exchange ex, Account actor, String method, String path, Map<String, String> q, String bodyStr)
                throws Exception;
    }

    final Map<String, JSONObject> sharedCategories = new HashMap<>();
    final List<JSONObject> categoryMembers = new ArrayList<>();
    final List<JSONObject> categoryInvites = new ArrayList<>();
    final Map<String, byte[]> storage = new HashMap<>();
    final Map<String, String> storageCreatedAt = new HashMap<>();
    final List<String> storageDeletes = new ArrayList<>();
    final List<Hook> hooks = new ArrayList<>();

    MockSupabaseServer() throws IOException {
        server = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
        acceptThread = new Thread(this::acceptLoop, "mock-supabase-http");
        acceptThread.setDaemon(true);
        acceptThread.start();
    }

    String baseUrl() {
        return "http://127.0.0.1:" + server.getLocalPort();
    }

    synchronized void expireAccessTokensForAccount(String accountId) {
        accountsByToken.entrySet().removeIf(e -> accountId.equals(e.getValue().id));
    }

    @Override
    public void close() {
        running = false;
        try { server.close(); } catch (IOException ignored) {}
    }

    private void acceptLoop() {
        while (running) {
            try {
                Socket sock = server.accept();
                Thread t = new Thread(() -> serveSocket(sock));
                t.setDaemon(true);
                t.start();
            } catch (IOException e) {
                if (!running) break;
            }
        }
    }

    private void serveSocket(Socket sock) {
        try (Socket s = sock) {
            BufferedInputStream in = new BufferedInputStream(s.getInputStream());
            OutputStream out = s.getOutputStream();
            String requestLine = readLine(in);
            if (requestLine == null || requestLine.isEmpty()) return;
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0];
            URI uri = URI.create("http://127.0.0.1" + parts[1]);
            Map<String, String> headers = new HashMap<>();
            String line;
            while ((line = readLine(in)) != null && !line.isEmpty()) {
                int idx = line.indexOf(':');
                if (idx > 0) {
                    headers.put(line.substring(0, idx).trim().toLowerCase(Locale.ROOT), line.substring(idx + 1).trim());
                }
            }
            byte[] body = new byte[0];
            String cl = headers.get("content-length");
            if (cl != null) {
                int len = Integer.parseInt(cl.trim());
                body = new byte[len];
                int off = 0;
                while (off < len) {
                    int n = in.read(body, off, len - off);
                    if (n < 0) break;
                    off += n;
                }
            } else if ("chunked".equalsIgnoreCase(headers.get("transfer-encoding"))) {
                ByteArrayOutputStream chunks = new ByteArrayOutputStream();
                while (true) {
                    String szLine = readLine(in);
                    if (szLine == null) break;
                    int sz = Integer.parseInt(szLine.trim().split(";")[0], 16);
                    if (sz == 0) break;
                    byte[] buf = new byte[sz];
                    int off = 0;
                    while (off < sz) {
                        int n = in.read(buf, off, sz - off);
                        if (n < 0) break;
                        off += n;
                    }
                    chunks.write(buf, 0, off);
                    readLine(in); // trailing CRLF
                }
                body = chunks.toByteArray();
            }
            handle(new Exchange(method, uri, headers, body, out));
        } catch (Exception ignored) {}
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int b;
        while ((b = in.read()) != -1) {
            if (b == '\n') break;
            if (b != '\r') buf.write(b);
        }
        if (b == -1 && buf.size() == 0) return null;
        return buf.toString(StandardCharsets.UTF_8);
    }

    private synchronized void handle(Exchange ex) throws IOException {
        try {
            String method = ex.method;
            String path = ex.uri.getPath();
            Map<String, String> query = parseQuery(ex.uri.getRawQuery());
            byte[] rawBody = ex.body;
            String bodyStr = new String(rawBody, StandardCharsets.UTF_8);

            // Auth endpoints
            if ("POST".equals(method) && "/auth/v1/signup".equals(path)) {
                JSONObject req = new JSONObject(bodyStr);
                String email = req.getString("email").trim().toLowerCase();
                String pw = req.getString("password");
                JSONObject data = req.optJSONObject("data");
                if (data == null) data = new JSONObject();
                String id = UUID.randomUUID().toString();
                String token = "tok-" + id;
                Account acc = new Account(id, email, pw, data, token);
                accountsById.put(id, acc);
                accountsByEmail.put(email, acc);
                accountsByToken.put(token, acc);
                accountsByRefreshToken.put("ref-" + id, acc);
                JSONObject resp = new JSONObject()
                        .put("id", id)
                        .put("email", email)
                        .put("user_metadata", data);
                sendJson(ex, 200, resp.toString());
                return;
            }
            if ("POST".equals(method) && "/auth/v1/token".equals(path)) {
                JSONObject req = new JSONObject(bodyStr);
                if ("refresh_token".equals(query.get("grant_type"))) {
                    String rt = req.optString("refresh_token", "");
                    Account acc = accountsByRefreshToken.remove(rt);
                    if (acc == null) {
                        sendJson(ex, 400, new JSONObject().put("error_code", "refresh_token_not_found").toString());
                        return;
                    }
                    int seq = ++refreshCounter;
                    String newToken = "tok-refreshed-" + seq + "-" + acc.id;
                    String newRefresh = "ref-" + seq + "-" + acc.id;
                    accountsByToken.put(newToken, acc);
                    accountsByRefreshToken.put(newRefresh, acc);
                    JSONObject resp = new JSONObject()
                            .put("access_token", newToken)
                            .put("refresh_token", newRefresh)
                            .put("expires_at", Instant.now().getEpochSecond() + 3600)
                            .put("user", new JSONObject()
                                    .put("id", acc.id)
                                    .put("email", acc.email)
                                    .put("user_metadata", acc.metadata));
                    sendJson(ex, 200, resp.toString());
                    return;
                }
                String email = req.optString("email", "").trim().toLowerCase();
                String pw = req.optString("password", "");
                Account acc = accountsByEmail.get(email);
                if (acc == null || !acc.credential.equals(pw)) {
                    sendJson(ex, 400, new JSONObject().put("error_code", "invalid_credentials").toString());
                    return;
                }
                String refreshToken = "ref-" + (++refreshCounter) + "-" + acc.id;
                accountsByToken.put(acc.token, acc);
                accountsByRefreshToken.put(refreshToken, acc);
                JSONObject resp = new JSONObject()
                        .put("access_token", acc.token)
                        .put("refresh_token", refreshToken)
                        .put("expires_at", Instant.now().getEpochSecond() + 3600)
                        .put("user", new JSONObject()
                                .put("id", acc.id)
                                .put("email", acc.email)
                                .put("user_metadata", acc.metadata));
                sendJson(ex, 200, resp.toString());
                return;
            }
            if ("POST".equals(method) && "/auth/v1/logout".equals(path)) {
                sendJson(ex, 200, "{}");
                return;
            }

            String auth = ex.headers.get("authorization");
            String token = auth != null && auth.startsWith("Bearer ") ? auth.substring(7) : "";
            Account actor = accountsByToken.get(token);
            if (actor == null) {
                sendJson(ex, 401, new JSONObject().put("message", "Unauthorized").toString());
                return;
            }

            for (Hook hook : new ArrayList<>(hooks)) {
                if (hook.handle(ex, actor, method, path, query, bodyStr)) {
                    return;
                }
            }

            if ("GET".equals(method) && "/auth/v1/user".equals(path)) {
                sendJson(ex, 200, new JSONObject()
                        .put("id", actor.id)
                        .put("email", actor.email)
                        .put("created_at", "2026-01-01T00:00:00Z")
                        .put("user_metadata", actor.metadata).toString());
                return;
            }

            if ("PUT".equals(method) && "/auth/v1/user".equals(path)) {
                JSONObject req = bodyStr.isEmpty() ? new JSONObject() : new JSONObject(bodyStr);
                JSONObject data = req.optJSONObject("data");
                if (data != null) {
                    java.util.Iterator<String> it = data.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        actor.metadata.put(k, data.get(k));
                    }
                }
                sendJson(ex, 200, new JSONObject()
                        .put("id", actor.id)
                        .put("email", actor.email)
                        .put("user_metadata", actor.metadata).toString());
                return;
            }

            if ("POST".equals(method) && "/functions/v1/delete-account".equals(path)) {
                accountsByEmail.remove(actor.email);
                accountsByToken.remove(actor.token);
                accountsById.remove(actor.id);
                workspaces.remove(actor.id);
                sendJson(ex, 200, new JSONObject().put("deleted", true).toString());
                return;
            }
            if (path.startsWith("/functions/v1/")) {
                sendJson(ex, 200, new JSONObject().put("sent", true).toString());
                return;
            }

            // Storage endpoints
            if ("POST".equals(method) && "/storage/v1/object/list/noticas-images".equals(path)) {
                JSONObject req = new JSONObject(bodyStr);
                String prefix = req.optString("prefix", "");
                JSONArray arr = new JSONArray();
                for (String key : storage.keySet()) {
                    if (key.startsWith(prefix + "/")) {
                        arr.put(new JSONObject()
                                .put("name", key.substring(prefix.length() + 1))
                                .put("created_at", storageCreatedAt.getOrDefault(key, "2020-01-01T00:00:00Z")));
                    }
                }
                sendJson(ex, 200, arr.toString());
                return;
            }
            if ("DELETE".equals(method) && "/storage/v1/object/noticas-images".equals(path)) {
                JSONObject req = new JSONObject(bodyStr);
                JSONArray prefixes = req.optJSONArray("prefixes");
                if (prefixes != null) {
                    for (int i = 0; i < prefixes.length(); i++) {
                        String pfx = prefixes.getString(i);
                        storage.remove(pfx);
                        storageCreatedAt.remove(pfx);
                        storageDeletes.add(pfx);
                    }
                }
                sendJson(ex, 200, "[]");
                return;
            }
            if (path.startsWith("/storage/v1/object/noticas-images/")) {
                String key = path.substring("/storage/v1/object/noticas-images/".length());
                if ("POST".equals(method)) {
                    storage.put(key, rawBody);
                    storageCreatedAt.putIfAbsent(key, Instant.now().toString());
                    sendJson(ex, 200, new JSONObject().put("Key", key).toString());
                    return;
                }
                if ("GET".equals(method)) {
                    byte[] b = storage.get(key);
                    if (b == null) {
                        sendJson(ex, 404, new JSONObject().put("message", "not found").toString());
                        return;
                    }
                    ex.writeResponse(200, "application/octet-stream", b);
                    return;
                }
            }

            // RPC endpoints
            if ("POST".equals(method) && path.startsWith("/rest/v1/rpc/")) {
                String rpc = path.substring("/rest/v1/rpc/".length());
                JSONObject p = bodyStr.isEmpty() ? new JSONObject() : new JSONObject(bodyStr);
                handleRpc(ex, actor, rpc, p);
                return;
            }

            // REST tables
            if (path.startsWith("/rest/v1/")) {
                String table = path.substring("/rest/v1/".length());
                handleRest(ex, actor, method, table, query, bodyStr);
                return;
            }

            sendJson(ex, 404, new JSONObject().put("message", "Unhandled " + method + " " + path).toString());
        } catch (Exception e) {
            sendJson(ex, 500, "{\"message\":" + JSONObject.quote(e.toString()) + "}");
        }
    }

    private void handleRest(Exchange ex, Account actor, String method, String table, Map<String, String> q, String body) throws Exception {
        if ("noticas_recovery_codes".equals(table)) {
            if ("GET".equals(method)) {
                String uid = eq(q, "user_id");
                JSONArray arr = new JSONArray();
                JSONObject row = recoveryCodes.get(uid != null ? uid : actor.id);
                if (row != null) arr.put(row);
                sendJson(ex, 200, arr.toString());
                return;
            }
            if ("POST".equals(method) || "PATCH".equals(method)) {
                JSONObject row = new JSONObject(body);
                String uid = row.optString("user_id", actor.id);
                row.put("user_id", uid);
                recoveryCodes.put(uid, row);
                sendJson(ex, 200, new JSONArray().put(row).toString());
                return;
            }
        }
        if ("noticas_workspaces".equals(table)) {
            if ("GET".equals(method)) {
                String uid = eq(q, "user_id");
                JSONArray arr = new JSONArray();
                JSONObject row = workspaces.get(uid != null ? uid : actor.id);
                if (row != null) arr.put(row);
                sendJson(ex, 200, arr.toString());
                return;
            }
            if ("POST".equals(method)) {
                JSONObject row = new JSONObject(body);
                workspaces.put(row.getString("user_id"), row);
                sendJson(ex, 201, new JSONArray().put(row).toString());
                return;
            }
            if ("PATCH".equals(method)) {
                String uid = eq(q, "user_id");
                String rev = eq(q, "revision");
                JSONObject row = workspaces.get(uid);
                if (row == null || (rev != null && !rev.equals(row.optString("revision")))) {
                    sendJson(ex, 200, "[]");
                    return;
                }
                JSONObject upd = new JSONObject(body);
                row.put("revision", upd.getString("revision"));
                row.put("ciphertext", upd.getString("ciphertext"));
                sendJson(ex, 200, new JSONArray().put(new JSONObject().put("revision", row.getString("revision"))).toString());
                return;
            }
        }

        if ("noticas_shared_lists".equals(table) && "GET".equals(method)) {
            String id = eq(q, "id");
            String catId = eq(q, "category_id");
            JSONArray arr = new JSONArray();
            for (JSONObject r : sharedLists.values()) {
                if (id != null && !id.equals(r.optString("id"))) continue;
                if (catId != null && !catId.equals(r.optString("category_id"))) continue;
                arr.put(r);
            }
            sendJson(ex, 200, arr.toString());
            return;
        }

        if ("noticas_list_members".equals(table) && "GET".equals(method)) {
            String lid = eq(q, "list_id");
            String uid = eq(q, "user_id");
            JSONArray arr = new JSONArray();
            for (JSONObject r : listMembers) {
                if (lid != null && !lid.equals(r.optString("list_id"))) continue;
                if (uid != null && !uid.equals(r.optString("user_id"))) continue;
                arr.put(r);
            }
            sendJson(ex, 200, arr.toString());
            return;
        }

        if ("noticas_list_invites".equals(table) && "GET".equals(method)) {
            String lid = eq(q, "list_id");
            JSONArray arr = new JSONArray();
            for (JSONObject r : listInvites) {
                if (lid != null && !lid.equals(r.optString("list_id"))) continue;
                if (lid == null && !actor.email.equals(r.optString("email")) && !actor.id.equals(r.optString("invited_by"))) continue;
                arr.put(r);
            }
            sendJson(ex, 200, arr.toString());
            return;
        }

        if ("noticas_list_handover_requests".equals(table) && "GET".equals(method)) {
            String lid = eq(q, "list_id");
            JSONArray arr = new JSONArray();
            for (JSONObject r : handoverRequests.values()) {
                if (lid != null && !lid.equals(r.optString("list_id"))) continue;
                if (actor.id.equals(r.optString("from_owner")) || actor.id.equals(r.optString("to_user"))) {
                    arr.put(r);
                }
            }
            sendJson(ex, 200, arr.toString());
            return;
        }

        if ("noticas_list_handovers".equals(table) && "GET".equals(method)) {
            String lid = eq(q, "list_id");
            JSONArray arr = new JSONArray();
            for (JSONObject r : listHandovers) {
                if (lid != null && !lid.equals(r.optString("list_id"))) continue;
                arr.put(r);
            }
            sendJson(ex, 200, arr.toString());
            return;
        }

        if ("noticas_shared_categories".equals(table) && "GET".equals(method)) {
            String id = eq(q, "id");
            JSONArray arr = new JSONArray();
            for (JSONObject r : sharedCategories.values()) {
                if (id != null && !id.equals(r.optString("id"))) continue;
                arr.put(r);
            }
            sendJson(ex, 200, arr.toString());
            return;
        }

        if ("noticas_category_members".equals(table) && "GET".equals(method)) {
            String cid = eq(q, "category_id");
            String uid = eq(q, "user_id");
            JSONArray arr = new JSONArray();
            for (JSONObject r : categoryMembers) {
                if (cid != null && !cid.equals(r.optString("category_id"))) continue;
                if (uid != null && !uid.equals(r.optString("user_id"))) continue;
                arr.put(r);
            }
            sendJson(ex, 200, arr.toString());
            return;
        }

        if ("noticas_category_invites".equals(table) && "GET".equals(method)) {
            String cid = eq(q, "category_id");
            JSONArray arr = new JSONArray();
            for (JSONObject r : categoryInvites) {
                if (cid != null && !cid.equals(r.optString("category_id"))) continue;
                if (cid == null && !actor.email.equals(r.optString("email")) && !actor.id.equals(r.optString("invited_by"))) continue;
                arr.put(r);
            }
            sendJson(ex, 200, arr.toString());
            return;
        }

        sendJson(ex, 404, new JSONObject().put("message", "Unknown table " + table).toString());
    }

    private void handleRpc(Exchange ex, Account actor, String rpc, JSONObject p) throws Exception {
        switch (rpc) {
            case "noticas_replace_reminder_schedule":
                sendJson(ex, 200, "true");
                return;

            case "noticas_create_shared_list": {
                String id = p.getString("p_id");
                sharedLists.put(id, new JSONObject()
                        .put("id", id)
                        .put("owner_id", actor.id)
                        .put("epoch", 1)
                        .put("revision", p.getString("p_revision"))
                        .put("generation", 1)
                        .put("ciphertext", p.getString("p_ciphertext"))
                        .put("rotation_due", false)
                        .put("deleted_at", JSONObject.NULL));
                listMembers.add(new JSONObject()
                        .put("list_id", id)
                        .put("user_id", actor.id)
                        .put("epoch", 1)
                        .put("role", "owner")
                        .put("wrapped_key", p.getString("p_wrapped_key"))
                        .put("signature", p.getString("p_signature"))
                        .put("accepted_at", Instant.now().toString()));
                sendJson(ex, 200, "null");
                return;
            }

            case "noticas_save_shared_list": {
                String id = p.getString("p_id");
                JSONObject row = sharedLists.get(id);
                if (row == null || !row.optString("revision").equals(p.getString("p_expected_revision"))) {
                    sendJson(ex, 200, row != null ? new JSONArray().put(row).toString() : "[]");
                    return;
                }
                row.put("revision", p.getString("p_new_revision"));
                row.put("epoch", p.getInt("p_epoch"));
                row.put("generation", row.optInt("generation", 1) + 1);
                row.put("ciphertext", p.getString("p_ciphertext"));
                sendJson(ex, 200, "[]");
                return;
            }

            case "noticas_invite_to_list": {
                String lid = p.getString("p_list_id");
                String email = p.getString("p_email").trim().toLowerCase();
                String role = p.optString("p_role", "editor");
                Account target = accountsByEmail.get(email);
                listInvites.removeIf(i -> lid.equals(i.optString("list_id")) && email.equals(i.optString("email")));
                listInvites.add(new JSONObject()
                        .put("list_id", lid)
                        .put("email", email)
                        .put("role", role)
                        .put("invited_by", actor.id)
                        .put("accepted_by", JSONObject.NULL)
                        .put("expires_at", Instant.now().plusSeconds(86400 * 7).toString()));
                JSONArray out = new JSONArray();
                if (target != null) {
                    out.put(new JSONObject()
                            .put("user_id", target.id)
                            .put("public_key", target.metadata.optString("noticas_public_key")));
                }
                sendJson(ex, 200, out.toString());
                return;
            }

            case "noticas_cancel_list_invite": {
                String lid = p.getString("p_list_id");
                String email = p.getString("p_email").trim().toLowerCase();
                listInvites.removeIf(i -> lid.equals(i.optString("list_id")) && email.equals(i.optString("email")));
                sendJson(ex, 200, "null");
                return;
            }

            case "noticas_add_list_member": {
                String lid = p.getString("p_list_id");
                String uid = p.getString("p_user_id");
                listMembers.removeIf(m -> lid.equals(m.optString("list_id")) && uid.equals(m.optString("user_id")));
                listMembers.add(new JSONObject()
                        .put("list_id", lid)
                        .put("user_id", uid)
                        .put("epoch", p.getInt("p_epoch"))
                        .put("role", p.getString("p_role"))
                        .put("wrapped_key", p.getString("p_wrapped_key"))
                        .put("signature", p.getString("p_signature"))
                        .put("accepted_at", JSONObject.NULL));
                sendJson(ex, 200, "null");
                return;
            }

            case "noticas_respond_to_invite": {
                String lid = p.getString("p_list_id");
                boolean accept = p.getBoolean("p_accept");
                if (accept) {
                    for (JSONObject m : listMembers) {
                        if (lid.equals(m.optString("list_id")) && actor.id.equals(m.optString("user_id"))) {
                            m.put("accepted_at", Instant.now().toString());
                        }
                    }
                    for (JSONObject inv : listInvites) {
                        if (lid.equals(inv.optString("list_id")) && actor.email.equals(inv.optString("email"))) {
                            inv.put("accepted_by", actor.id);
                        }
                    }
                } else {
                    listMembers.removeIf(m -> lid.equals(m.optString("list_id")) && actor.id.equals(m.optString("user_id")));
                    listInvites.removeIf(i -> lid.equals(i.optString("list_id")) && actor.email.equals(i.optString("email")));
                }
                sendJson(ex, 200, "null");
                return;
            }

            case "noticas_list_owner_signing_key": {
                JSONObject row = sharedLists.get(p.getString("p_list_id"));
                Account owner = row != null ? accountsById.get(row.getString("owner_id")) : null;
                String sk = owner != null ? owner.metadata.optString("noticas_signing_public_key") : "";
                sendJson(ex, 200, JSONObject.quote(sk));
                return;
            }

            case "noticas_list_owner_email": {
                JSONObject row = sharedLists.get(p.getString("p_list_id"));
                Account owner = row != null ? accountsById.get(row.getString("owner_id")) : null;
                sendJson(ex, 200, JSONObject.quote(owner != null ? owner.email : ""));
                return;
            }

            case "noticas_list_names":
            case "noticas_category_names":
                sendJson(ex, 200, "[]");
                return;

            case "noticas_list_people_keys": {
                String lid = p.getString("p_list_id");
                JSONArray out = new JSONArray();
                for (JSONObject m : listMembers) {
                    if (!lid.equals(m.optString("list_id"))) continue;
                    Account a = accountsById.get(m.getString("user_id"));
                    if (a != null) {
                        out.put(new JSONObject()
                                .put("user_id", a.id)
                                .put("email", a.email)
                                .put("public_key", a.metadata.optString("noticas_public_key")));
                    }
                }
                sendJson(ex, 200, out.toString());
                return;
            }

            case "noticas_rotate_list_key": {
                String lid = p.getString("p_id");
                JSONObject row = sharedLists.get(lid);
                if (row == null || !row.optString("revision").equals(p.getString("p_expected_revision"))) {
                    sendJson(ex, 200, row != null ? new JSONArray().put(row).toString() : "[]");
                    return;
                }
                int newEpoch = p.getInt("p_new_epoch");
                row.put("revision", p.getString("p_new_revision"));
                row.put("epoch", newEpoch);
                row.put("generation", row.optInt("generation", 1) + 1);
                row.put("ciphertext", p.getString("p_ciphertext"));
                row.put("rotation_due", false);
                JSONArray removed = p.optJSONArray("p_removed");
                if (removed != null) {
                    for (int i = 0; i < removed.length(); i++) {
                        String rid = removed.getString(i);
                        listMembers.removeIf(m -> lid.equals(m.optString("list_id")) && rid.equals(m.optString("user_id")));
                    }
                }
                JSONArray grants = p.getJSONArray("p_grants");
                for (int i = 0; i < grants.length(); i++) {
                    JSONObject g = grants.getJSONObject(i);
                    String uid = g.getString("user_id");
                    Object prevAccepted = JSONObject.NULL;
                    for (JSONObject m : listMembers) {
                        if (lid.equals(m.optString("list_id")) && uid.equals(m.optString("user_id"))) {
                            prevAccepted = m.opt("accepted_at");
                        }
                    }
                    listMembers.removeIf(m -> lid.equals(m.optString("list_id")) && uid.equals(m.optString("user_id")));
                    listMembers.add(new JSONObject()
                            .put("list_id", lid)
                            .put("user_id", uid)
                            .put("epoch", newEpoch)
                            .put("role", g.getString("role"))
                            .put("wrapped_key", g.getString("wrapped_key"))
                            .put("signature", g.getString("signature"))
                            .put("accepted_at", prevAccepted == null ? JSONObject.NULL : prevAccepted));
                }
                sendJson(ex, 200, "[]");
                return;
            }

            case "noticas_leave_list": {
                String lid = p.getString("p_list_id");
                listMembers.removeIf(m -> lid.equals(m.optString("list_id")) && actor.id.equals(m.optString("user_id")));
                JSONObject row = sharedLists.get(lid);
                if (row != null) row.put("rotation_due", true);
                sendJson(ex, 200, "null");
                return;
            }

            case "noticas_delete_shared_list": {
                String lid = p.getString("p_id");
                sharedLists.remove(lid);
                listMembers.removeIf(m -> lid.equals(m.optString("list_id")));
                listInvites.removeIf(i -> lid.equals(i.optString("list_id")));
                handoverRequests.remove(lid);
                sendJson(ex, 200, "null");
                return;
            }

            case "noticas_list_heir": {
                String lid = p.getString("p_list_id");
                JSONArray out = new JSONArray();
                for (JSONObject m : listMembers) {
                    if (!lid.equals(m.optString("list_id"))) continue;
                    if (!"editor".equals(m.optString("role")) || m.isNull("accepted_at")) continue;
                    Account a = accountsById.get(m.getString("user_id"));
                    if (a != null) {
                        out.put(new JSONObject()
                                .put("user_id", a.id)
                                .put("signing_key", a.metadata.optString("noticas_signing_public_key")));
                    }
                }
                sendJson(ex, 200, out.toString());
                return;
            }

            case "noticas_ask_to_take_list": {
                String lid = p.getString("p_list_id");
                handoverRequests.put(lid, new JSONObject()
                        .put("list_id", lid)
                        .put("from_owner", actor.id)
                        .put("to_user", p.getString("p_to"))
                        .put("epoch", p.getInt("p_epoch"))
                        .put("payload", p.getString("p_payload"))
                        .put("signature", p.getString("p_signature"))
                        .put("wrapped_challenge", p.isNull("p_wrapped_challenge") ? JSONObject.NULL : p.optString("p_wrapped_challenge", null))
                        .put("expires_at", Instant.now().plusSeconds(86400 * 7).toString())
                        .put("accepted_at", JSONObject.NULL)
                        .put("declined_at", JSONObject.NULL));
                sendJson(ex, 200, "null");
                return;
            }

            case "noticas_withdraw_list_handover": {
                handoverRequests.remove(p.getString("p_list_id"));
                sendJson(ex, 200, "true");
                return;
            }

            case "noticas_answer_list_handover": {
                String lid = p.getString("p_list_id");
                boolean accept = p.getBoolean("p_accept");
                JSONObject req = handoverRequests.get(lid);
                if (req == null) {
                    sendJson(ex, 400, new JSONObject().put("code", "NS005").toString());
                    return;
                }
                if (!accept) {
                    req.put("declined_at", Instant.now().toString());
                    sendJson(ex, 200, JSONObject.quote("declined"));
                    return;
                }
                String oldOwner = req.getString("from_owner");
                String newOwner = actor.id;
                JSONObject row = sharedLists.get(lid);
                row.put("owner_id", newOwner);
                row.put("rotation_due", true);
                listHandovers.add(new JSONObject()
                        .put("list_id", lid)
                        .put("epoch", req.getInt("epoch"))
                        .put("from_owner", oldOwner)
                        .put("to_owner", newOwner)
                        .put("payload", p.getString("p_payload"))
                        .put("signature", p.getString("p_signature"))
                        .put("to_signature", p.isNull("p_to_signature") ? JSONObject.NULL : p.optString("p_to_signature", null))
                        .put("challenge", p.isNull("p_challenge") ? JSONObject.NULL : p.optString("p_challenge", null)));
                handoverRequests.remove(lid);
                // As the migration: the owner before is no longer on the list.
                listMembers.removeIf(m -> lid.equals(m.optString("list_id")) && oldOwner.equals(m.optString("user_id")));
                sendJson(ex, 200, JSONObject.quote("taken"));
                return;
            }

            case "noticas_create_shared_category": {
                String cid = p.getString("p_id");
                sharedCategories.put(cid, new JSONObject()
                        .put("id", cid)
                        .put("owner_id", actor.id)
                        .put("epoch", 1)
                        .put("revision", p.getString("p_revision"))
                        .put("generation", 1)
                        .put("ciphertext", p.getString("p_ciphertext"))
                        .put("rotation_due", false));
                categoryMembers.add(new JSONObject()
                        .put("category_id", cid)
                        .put("user_id", actor.id)
                        .put("epoch", 1)
                        .put("role", "owner")
                        .put("wrapped_key", p.getString("p_wrapped_key"))
                        .put("signature", p.getString("p_signature"))
                        .put("accepted_at", Instant.now().toString()));
                sendJson(ex, 200, "null");
                return;
            }

            case "noticas_save_shared_category": {
                String cid = p.getString("p_id");
                JSONObject row = sharedCategories.get(cid);
                if (row == null || !row.optString("revision").equals(p.getString("p_expected_revision"))) {
                    sendJson(ex, 200, row != null ? new JSONArray().put(row).toString() : "[]");
                    return;
                }
                row.put("revision", p.getString("p_new_revision"));
                row.put("epoch", p.getInt("p_epoch"));
                row.put("generation", row.optInt("generation", 1) + 1);
                row.put("ciphertext", p.getString("p_ciphertext"));
                sendJson(ex, 200, "[]");
                return;
            }

            case "noticas_create_category_list": {
                String cid = p.getString("p_category_id");
                String lid = p.getString("p_list_id");
                String rev = p.getString("p_revision");
                JSONObject existing = sharedLists.get(lid);
                if (existing != null) {
                    boolean sameCat = cid.equals(existing.optString("category_id"));
                    boolean sameRev = rev.equals(existing.optString("revision"));
                    boolean live = existing.isNull("deleted_at");
                    if (sameCat && sameRev && live) {
                        sendJson(ex, 200, "null");
                        return;
                    }
                    sendJson(ex, 409, new JSONObject()
                            .put("code", "23505")
                            .put("message", "Shared list already exists")
                            .toString());
                    return;
                }
                long activeInCat = sharedLists.values().stream()
                        .filter(r -> cid.equals(r.optString("category_id")) && r.isNull("deleted_at"))
                        .count();
                if (activeInCat >= 30) {
                    sendJson(ex, 400, new JSONObject()
                            .put("code", "NL007")
                            .put("message", "Shared category holds at most 30 lists")
                            .toString());
                    return;
                }
                JSONObject catRow = sharedCategories.get(cid);
                sharedLists.put(lid, new JSONObject()
                        .put("id", lid)
                        .put("category_id", cid)
                        .put("owner_id", catRow.getString("owner_id"))
                        .put("epoch", p.getInt("p_epoch"))
                        .put("revision", rev)
                        .put("generation", 1)
                        .put("ciphertext", p.getString("p_ciphertext"))
                        .put("deleted_at", JSONObject.NULL));
                sendJson(ex, 200, "null");
                return;
            }

            case "noticas_delete_category_list": {
                JSONObject row = sharedLists.get(p.getString("p_list_id"));
                if (row != null) row.put("deleted_at", Instant.now().toString());
                sendJson(ex, 200, "null");
                return;
            }

            case "noticas_invite_to_category": {
                String cid = p.getString("p_category_id");
                String email = p.getString("p_email").trim().toLowerCase();
                Account target = accountsByEmail.get(email);
                categoryInvites.removeIf(i -> cid.equals(i.optString("category_id")) && email.equals(i.optString("email")));
                categoryInvites.add(new JSONObject()
                        .put("category_id", cid)
                        .put("email", email)
                        .put("invited_by", actor.id)
                        .put("accepted_by", JSONObject.NULL)
                        .put("expires_at", Instant.now().plusSeconds(86400 * 7).toString()));
                JSONArray out = new JSONArray();
                if (target != null) {
                    out.put(new JSONObject()
                            .put("user_id", target.id)
                            .put("public_key", target.metadata.optString("noticas_public_key")));
                }
                sendJson(ex, 200, out.toString());
                return;
            }

            case "noticas_cancel_category_invite": {
                String cid = p.getString("p_category_id");
                String email = p.getString("p_email").trim().toLowerCase();
                categoryInvites.removeIf(i -> cid.equals(i.optString("category_id")) && email.equals(i.optString("email")));
                sendJson(ex, 200, "null");
                return;
            }

            case "noticas_add_category_member": {
                String cid = p.getString("p_category_id");
                String uid = p.getString("p_user_id");
                categoryMembers.removeIf(m -> cid.equals(m.optString("category_id")) && uid.equals(m.optString("user_id")));
                categoryMembers.add(new JSONObject()
                        .put("category_id", cid)
                        .put("user_id", uid)
                        .put("epoch", p.getInt("p_epoch"))
                        .put("role", "editor")
                        .put("wrapped_key", p.getString("p_wrapped_key"))
                        .put("signature", p.getString("p_signature"))
                        .put("accepted_at", JSONObject.NULL));
                sendJson(ex, 200, "null");
                return;
            }

            case "noticas_respond_to_category_invite": {
                String cid = p.getString("p_category_id");
                boolean accept = p.getBoolean("p_accept");
                if (accept) {
                    for (JSONObject m : categoryMembers) {
                        if (cid.equals(m.optString("category_id")) && actor.id.equals(m.optString("user_id"))) {
                            m.put("accepted_at", Instant.now().toString());
                        }
                    }
                } else {
                    categoryMembers.removeIf(m -> cid.equals(m.optString("category_id")) && actor.id.equals(m.optString("user_id")));
                    categoryInvites.removeIf(i -> cid.equals(i.optString("category_id")) && actor.email.equals(i.optString("email")));
                }
                sendJson(ex, 200, "null");
                return;
            }

            case "noticas_category_owner_signing_key": {
                JSONObject row = sharedCategories.get(p.getString("p_category_id"));
                Account owner = row != null ? accountsById.get(row.getString("owner_id")) : null;
                sendJson(ex, 200, JSONObject.quote(owner != null ? owner.metadata.optString("noticas_signing_public_key") : ""));
                return;
            }

            case "noticas_category_owner_email": {
                JSONObject row = sharedCategories.get(p.getString("p_category_id"));
                Account owner = row != null ? accountsById.get(row.getString("owner_id")) : null;
                sendJson(ex, 200, JSONObject.quote(owner != null ? owner.email : ""));
                return;
            }

            case "noticas_rotate_category_key": {
                String cid = p.getString("p_id");
                JSONObject row = sharedCategories.get(cid);
                if (row == null || !row.optString("revision").equals(p.getString("p_expected_revision"))) {
                    sendJson(ex, 200, row != null ? new JSONArray().put(row).toString() : "[]");
                    return;
                }
                int newEpoch = p.getInt("p_new_epoch");
                row.put("revision", p.getString("p_new_revision"));
                row.put("epoch", newEpoch);
                row.put("generation", row.optInt("generation", 1) + 1);
                row.put("ciphertext", p.getString("p_ciphertext"));
                JSONArray removed = p.optJSONArray("p_removed");
                if (removed != null) {
                    for (int i = 0; i < removed.length(); i++) {
                        String rid = removed.getString(i);
                        categoryMembers.removeIf(m -> cid.equals(m.optString("category_id")) && rid.equals(m.optString("user_id")));
                    }
                }
                JSONArray grants = p.getJSONArray("p_grants");
                for (int i = 0; i < grants.length(); i++) {
                    JSONObject g = grants.getJSONObject(i);
                    String uid = g.getString("user_id");
                    Object prevAcc = JSONObject.NULL;
                    for (JSONObject m : categoryMembers) {
                        if (cid.equals(m.optString("category_id")) && uid.equals(m.optString("user_id"))) {
                            prevAcc = m.opt("accepted_at");
                        }
                    }
                    categoryMembers.removeIf(m -> cid.equals(m.optString("category_id")) && uid.equals(m.optString("user_id")));
                    categoryMembers.add(new JSONObject()
                            .put("category_id", cid)
                            .put("user_id", uid)
                            .put("epoch", newEpoch)
                            .put("role", g.getString("role"))
                            .put("wrapped_key", g.getString("wrapped_key"))
                            .put("signature", g.getString("signature"))
                            .put("accepted_at", prevAcc == null ? JSONObject.NULL : prevAcc));
                }
                sendJson(ex, 200, "[]");
                return;
            }

            case "noticas_leave_category": {
                String cid = p.getString("p_category_id");
                categoryMembers.removeIf(m -> cid.equals(m.optString("category_id")) && actor.id.equals(m.optString("user_id")));
                sendJson(ex, 200, "null");
                return;
            }

            case "noticas_delete_shared_category": {
                String cid = p.getString("p_id");
                sharedCategories.remove(cid);
                sharedLists.values().removeIf(r -> cid.equals(r.optString("category_id")));
                categoryMembers.removeIf(m -> cid.equals(m.optString("category_id")));
                categoryInvites.removeIf(i -> cid.equals(i.optString("category_id")));
                sendJson(ex, 200, "null");
                return;
            }

            default:
                sendJson(ex, 404, new JSONObject().put("message", "Unknown RPC " + rpc).toString());
        }
    }

    private static String eq(Map<String, String> q, String key) {
        String v = q.get(key);
        return v != null && v.startsWith("eq.") ? v.substring(3) : null;
    }

    private static Map<String, String> parseQuery(String raw) {
        Map<String, String> m = new HashMap<>();
        if (raw == null || raw.isEmpty()) return m;
        for (String pair : raw.split("&")) {
            int eq = pair.indexOf('=');
            if (eq > 0) {
                String k = URLDecoder.decode(pair.substring(0, eq), StandardCharsets.UTF_8);
                String v = URLDecoder.decode(pair.substring(eq + 1), StandardCharsets.UTF_8);
                m.put(k, v);
            }
        }
        return m;
    }

    static void sendJson(Exchange ex, int status, String json) throws IOException {
        byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
        ex.writeResponse(status, "application/json", bytes);
    }
}
