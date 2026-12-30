package com.grupico.noticas;

/**
 * Always-enabled activity targeted by the launcher {@code <activity-alias>} entries, share intents,
 * reminders, and shortcuts. Keeping this class separate from {@code .MainActivity} lets the default
 * launcher alias keep the {@code .MainActivity} component name so existing home-screen icons survive
 * updates, while switching launcher icons never disables sharing or reminder intents.
 */
public final class BoardActivity extends MainActivity {}
