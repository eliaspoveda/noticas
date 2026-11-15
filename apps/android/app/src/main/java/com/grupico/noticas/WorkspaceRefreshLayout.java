package com.grupico.noticas;

import android.content.Context;
import android.view.MotionEvent;
import android.view.ViewConfiguration;
import android.webkit.WebView;

import androidx.swiperefreshlayout.widget.SwipeRefreshLayout;

final class WorkspaceRefreshLayout extends SwipeRefreshLayout {
    private final WebView web;
    private final int touchSlop;
    private final float density;
    private float downX, downY;
    private boolean canPull, directionLocked;
    private int gesture;

    WorkspaceRefreshLayout(Context context, WebView web) {
        super(context);
        this.web = web;
        touchSlop = ViewConfiguration.get(context).getScaledTouchSlop();
        density = getResources().getDisplayMetrics().density;
        setEnabled(false);
        setOnChildScrollUpCallback((layout, child) -> !canPull || web.canScrollVertically(-1));
        // WebView collapses CSS viewport heights when its layout height is WRAP_CONTENT.
        addView(web, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
    }

    @Override
    public boolean onInterceptTouchEvent(MotionEvent event) {
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                int current = ++gesture;
                downX = event.getX();
                downY = event.getY();
                directionLocked = false;
                canPull = isEnabled() && !isRefreshing() && event.getToolType(0) == MotionEvent.TOOL_TYPE_FINGER;
                boolean intercepted = super.onInterceptTouchEvent(event);
                if (canPull) {
                    // WebView's scroll position does not include scrollable lists inside the page.
                    canPull = false;
                    String script = "window.noticasCanPullToRefresh?.(" + downX / density + "," + downY / density + ") === true";
                    web.evaluateJavascript(script, result -> {
                        if (current == gesture && !directionLocked) canPull = "true".equals(result);
                    });
                }
                return intercepted;
            case MotionEvent.ACTION_MOVE:
                if (!directionLocked) {
                    float dx = Math.abs(event.getX() - downX);
                    float dy = event.getY() - downY;
                    if (Math.max(dx, Math.abs(dy)) <= touchSlop) return false;
                    canPull = canPull && dy > dx
                            && event.getEventTime() - event.getDownTime() < 350;
                    directionLocked = true;
                }
                break;
            case MotionEvent.ACTION_POINTER_DOWN:
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_CANCEL:
                directionLocked = true;
                canPull = false;
                break;
        }
        return super.onInterceptTouchEvent(event);
    }
}
