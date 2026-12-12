package dev.portfolio.credittracker.reports;

import java.math.BigDecimal;
import java.util.List;

public final class Csv {
    private Csv() {}

    public static String table(List<String> headers, Iterable<? extends List<?>> rows) {
        var output = new StringBuilder("\uFEFF");
        append(output, headers);
        for (var row : rows) append(output, row);
        return output.toString();
    }

    private static void append(StringBuilder output, List<?> row) {
        for (int index = 0; index < row.size(); index++) {
            if (index > 0) output.append(';');
            Object value = row.get(index);
            String text = value == null ? "" : value instanceof BigDecimal number
                    ? number.toPlainString().replace('.', ',') : value.toString();
            if (!(value instanceof Number) && !text.stripLeading().isEmpty()
                    && "=+-@".indexOf(text.stripLeading().charAt(0)) >= 0) text = "'" + text;
            output.append('"').append(text.replace("\"", "\"\"")).append('"');
        }
        output.append("\r\n");
    }
}
