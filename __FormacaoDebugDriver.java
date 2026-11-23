
import com.sun.jdi.*;
import com.sun.jdi.connect.*;
import com.sun.jdi.event.*;
import com.sun.jdi.request.*;
import java.io.*;
import java.util.*;

public class __FormacaoDebugDriver {
    private static final int MAX_STEPS = 200;

    private static String escapeJson(String s) {
        if (s == null) return "";
        StringBuilder sb = new StringBuilder(s.length() + 16);
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '\\': sb.append("\\\\"); break;
                case '"': sb.append("\\\""); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                default:
                    if (c < 0x20) sb.append(String.format("\\u%04x", (int) c));
                    else sb.append(c);
            }
        }
        return sb.toString();
    }

    private static String shortType(String full) {
        if (full == null) return "";
        int dot = full.lastIndexOf('.');
        String s = dot >= 0 ? full.substring(dot + 1) : full;
        int dollar = s.lastIndexOf('$');
        if (dollar >= 0 && dollar + 1 < s.length()) {
            String inner = s.substring(dollar + 1);
            if (!inner.matches("\\d+")) return inner;
        }
        return s;
    }

    private static String friendlyMethod(String method) {
        if (method != null && method.startsWith("lambda$")) {
            int last = method.lastIndexOf('$');
            String idx = last >= 0 ? method.substring(last + 1) : "0";
            try {
                return "lambda #" + (Integer.parseInt(idx) + 1);
            } catch (NumberFormatException ignored) {
                return "lambda";
            }
        }
        return method;
    }

    private static String formatValue(Value val, int depth) {
        if (val == null) return "null";
        if (val instanceof StringReference sr) {
            return "\"" + sr.value() + "\"";
        }
        if (val instanceof PrimitiveValue) {
            return val.toString();
        }
        if (val instanceof ArrayReference arr) {
            if (depth > 1) return "[" + arr.length() + " itens]";
            int len = Math.min(arr.length(), 12);
            StringBuilder sb = new StringBuilder("[");
            for (int i = 0; i < len; i++) {
                if (i > 0) sb.append(", ");
                sb.append(formatValue(arr.getValue(i), depth + 1));
            }
            if (arr.length() > len) sb.append(", ...");
            sb.append("]");
            return sb.toString();
        }
        if (val instanceof ObjectReference obj) {
            ReferenceType rt = obj.referenceType();
            String tname = rt.name();
            if (tname.equals("java.lang.Integer") || tname.equals("java.lang.Long")
                || tname.equals("java.lang.Double") || tname.equals("java.lang.Float")
                || tname.equals("java.lang.Boolean") || tname.equals("java.lang.Character")
                || tname.equals("java.lang.Short") || tname.equals("java.lang.Byte")) {
                Field f = rt.fieldByName("value");
                if (f != null) {
                    Value fv = obj.getValue(f);
                    return fv == null ? "null" : fv.toString();
                }
            }
            if (tname.equals("java.util.ImmutableCollections$ListN")) {
                Field elField = rt.fieldByName("elements");
                if (elField != null && obj.getValue(elField) instanceof ArrayReference arr) {
                    int len = Math.min(arr.length(), 10);
                    StringBuilder sb = new StringBuilder("[");
                    for (int i = 0; i < len; i++) {
                        if (i > 0) sb.append(", ");
                        sb.append(formatValue(arr.getValue(i), depth));
                    }
                    if (arr.length() > len) sb.append(", ...");
                    sb.append("]");
                    return sb.toString();
                }
            }
            if (tname.equals("java.util.ImmutableCollections$List12")) {
                Field e0 = rt.fieldByName("e0");
                Field e1 = rt.fieldByName("e1");
                StringBuilder sb = new StringBuilder("[");
                if (e0 != null) sb.append(formatValue(obj.getValue(e0), depth));
                if (e1 != null) {
                    Value v1 = obj.getValue(e1);
                    if (v1 != null && !v1.toString().contains("EMPTY")) {
                        sb.append(", ").append(formatValue(v1, depth));
                    }
                }
                sb.append("]");
                return sb.toString();
            }
            if (tname.equals("java.util.ArrayList") || tname.equals("java.util.Arrays$ArrayList")) {
                Field edField = rt.fieldByName("elementData");
                if (edField == null) edField = rt.fieldByName("a");
                Field sizeField = rt.fieldByName("size");
                if (edField != null && obj.getValue(edField) instanceof ArrayReference arr) {
                    int sz = (sizeField != null && obj.getValue(sizeField) instanceof IntegerValue iv)
                        ? iv.value() : arr.length();
                    int len = Math.min(sz, 12);
                    StringBuilder sb = new StringBuilder("[");
                    for (int i = 0; i < len; i++) {
                        if (i > 0) sb.append(", ");
                        sb.append(formatValue(arr.getValue(i), depth + 1));
                    }
                    if (sz > len) sb.append(", ...");
                    sb.append("]");
                    return sb.toString();
                }
            }
            if (depth > 1) return shortType(tname);
            List<Field> fields = rt.allFields();
            StringBuilder sb = new StringBuilder(shortType(tname) + " { ");
            int count = 0;
            for (Field f : fields) {
                if (f.isStatic()) continue;
                if (count >= 5) { sb.append(", ..."); break; }
                if (count > 0) sb.append(", ");
                sb.append(f.name()).append("=").append(formatValue(obj.getValue(f), depth + 1));
                count++;
            }
            sb.append(" }");
            return count == 0 ? shortType(tname) : sb.toString();
        }
        return val.toString();
    }

    public static void main(String[] args) throws Exception {
        String className = args[0];
        String cp = args[1];

        LaunchingConnector connector = Bootstrap.virtualMachineManager().defaultConnector();
        Map<String, Connector.Argument> env = connector.defaultArguments();
        env.get("main").setValue(className);
        env.get("options").setValue("-cp \"" + cp + "\"");

        VirtualMachine vm = connector.launch(env);
        Process proc = vm.process();

        StringBuffer outBuf = new StringBuffer();
        StringBuffer errBuf = new StringBuffer();

        Thread outReader = new Thread(() -> {
            try (InputStream is = proc.getInputStream()) {
                byte[] buf = new byte[1024];
                int n;
                while ((n = is.read(buf)) != -1) {
                    outBuf.append(new String(buf, 0, n, "UTF-8"));
                }
            } catch (IOException ignored) {}
        });
        Thread errReader = new Thread(() -> {
            try (InputStream is = proc.getErrorStream()) {
                byte[] buf = new byte[1024];
                int n;
                while ((n = is.read(buf)) != -1) {
                    errBuf.append(new String(buf, 0, n, "UTF-8"));
                }
            } catch (IOException ignored) {}
        });
        outReader.setDaemon(true);
        errReader.setDaemon(true);
        outReader.start();
        errReader.start();

        EventRequestManager erm = vm.eventRequestManager();
        ClassPrepareRequest cpr = erm.createClassPrepareRequest();
        cpr.addClassFilter(className);
        cpr.enable();

        List<String> stepJsons = new ArrayList<>();
        boolean truncated = false;
        boolean stepEnabled = false;

        EventQueue queue = vm.eventQueue();
        boolean running = true;
        while (running) {
            EventSet eventSet = queue.remove();
            for (Event event : eventSet) {
                if (event instanceof ClassPrepareEvent cpe && !stepEnabled) {
                    StepRequest sr = erm.createStepRequest(
                        cpe.thread(), StepRequest.STEP_LINE, StepRequest.STEP_INTO
                    );
                    sr.addClassFilter(className);
                    sr.addClassFilter(className + "$*");
                    // Only filter main class for clarity
                    erm.deleteEventRequest(sr);
                    StepRequest srClean = erm.createStepRequest(
                        cpe.thread(), StepRequest.STEP_LINE, StepRequest.STEP_INTO
                    );
                    srClean.addClassFilter(className);
                    srClean.enable();
                    stepEnabled = true;
                } else if (event instanceof StepEvent se) {
                    if (stepJsons.size() >= MAX_STEPS) {
                        truncated = true;
                        vm.exit(0);
                        running = false;
                        break;
                    }
                    Location loc = se.location();
                    int line = loc.lineNumber();
                    String method = loc.method().name();
                    if (line > 0 && !method.equals("<clinit>")) {
                        // Give stdout pipe a brief moment to flush previous println
                        try { Thread.sleep(2); } catch (InterruptedException ignored) {}
                        StringBuilder varsJson = new StringBuilder("[");
                        try {
                            StackFrame frame = se.thread().frame(0);
                            List<LocalVariable> locals = frame.visibleVariables();
                            boolean firstVar = true;
                            for (LocalVariable lv : locals) {
                                if (lv.name().equals("args") && method.equals("main")) continue;
                                Value v = frame.getValue(lv);
                                if (!firstVar) varsJson.append(",");
                                firstVar = false;
                                varsJson.append("{\"name\":\"").append(escapeJson(lv.name()))
                                    .append("\",\"type\":\"").append(escapeJson(shortType(lv.typeName())))
                                    .append("\",\"value\":\"").append(escapeJson(formatValue(v, 0)))
                                    .append("\"}");
                            }
                        } catch (AbsentInformationException | IncompatibleThreadStateException ignored) {}
                        varsJson.append("]");

                        String stepJson = "{\"line\":" + line
                            + ",\"method\":\"" + escapeJson(friendlyMethod(method)) + "\""
                            + ",\"vars\":" + varsJson
                            + ",\"stdout\":\"" + escapeJson(outBuf.toString()) + "\"}";
                        stepJsons.add(stepJson);
                    }
                } else if (event instanceof VMDeathEvent || event instanceof VMDisconnectEvent) {
                    running = false;
                }
            }
            if (running) {
                eventSet.resume();
            }
        }

        outReader.join(500);
        errReader.join(500);

        StringBuilder finalJson = new StringBuilder();
        finalJson.append("__DEBUG_JSON__");
        finalJson.append("{\"steps\":[");
        for (int i = 0; i < stepJsons.size(); i++) {
            if (i > 0) finalJson.append(",");
            finalJson.append(stepJsons.get(i));
        }
        finalJson.append("],\"stdout\":\"").append(escapeJson(outBuf.toString()))
            .append("\",\"stderr\":\"").append(escapeJson(errBuf.toString()))
            .append("\",\"code\":").append(errBuf.length() > 0 ? 1 : 0)
            .append(",\"truncated\":").append(truncated)
            .append("}");
        System.out.println(finalJson.toString());
    }
}
