package com.mitu.ai.ai;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Where the time went for one answer: each step with the moment it happened ("web lookup done @420 ms",
 * "first word @910 ms"). It goes to the log and to the page (a "timing" event in the answer stream),
 * so a slow answer shows its cause instead of being a guess.
 *
 * <p>The answering thread holds the current trace; work run on other threads gets the instance itself.
 */
public final class Trace {

    private static final ThreadLocal<Trace> CURRENT = new ThreadLocal<>();

    private final long start = System.nanoTime();
    private final List<String> steps = Collections.synchronizedList(new ArrayList<>());
    private volatile long firstTokenMs = -1;

    /** Starts a trace for this thread's answer. */
    public static Trace begin() {
        Trace t = new Trace();
        CURRENT.set(t);
        return t;
    }

    /** This thread's trace, or null when nothing is being traced (tests, uploads). */
    public static Trace current() {
        return CURRENT.get();
    }

    public static void end() {
        CURRENT.remove();
    }

    /** Notes a step on this thread's trace, if there is one. */
    public static void mark(String step) {
        Trace t = CURRENT.get();
        if (t != null) t.note(step);
    }

    public void note(String step) {
        steps.add(step + " @" + elapsedMs() + " ms");
    }

    public void firstToken() {
        if (firstTokenMs < 0) {
            firstTokenMs = elapsedMs();
            note("first word");
        }
    }

    public long elapsedMs() {
        return (System.nanoTime() - start) / 1_000_000;
    }

    public long firstTokenMs() {
        return firstTokenMs;
    }

    public List<String> steps() {
        synchronized (steps) {
            return List.copyOf(steps);
        }
    }
}
