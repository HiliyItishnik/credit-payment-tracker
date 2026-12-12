package dev.portfolio.credittracker.reports;

import dev.portfolio.credittracker.domain.CalculationException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.sql.Types;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.UUID;

@Service
public class ReportService {
    public record PaymentRow(UUID id, UUID loanId, String loanName, String debtType, LocalDate paidOn,
                             LocalDate dueDate, BigDecimal amount, BigDecimal principal, BigDecimal interest,
                             BigDecimal balance, int installment) {}
    public record PaymentPage(List<PaymentRow> rows, long total, int page, int size) {}
    public record MonthRow(YearMonth month, BigDecimal income, BigDecimal expenses, BigDecimal payments,
                           BigDecimal principal, BigDecimal interest, BigDecimal remaining) {}
    private record Range(LocalDate from, LocalDate to, UUID loan) {}

    private static final String PAYMENT_FROM = """
             FROM payments p JOIN loans l ON l.id = p.loan_id
             CROSS JOIN LATERAL (SELECT COALESCE(p.paid_on, CAST(p.recorded_at AT TIME ZONE :zone AS date)) AS paid_on) dates
             WHERE l.deleted_at IS NULL AND dates.paid_on >= :from AND dates.paid_on < :end
               AND (CAST(:loan AS uuid) IS NULL OR l.id = :loan)
            """;
    private static final String PAYMENT_SELECT = """
            SELECT p.id, l.id, l.name, l.debt_type, dates.paid_on, p.due_date,
                   p.amount, p.principal, p.interest, p.balance, p.installment_number
            """;
    private final JdbcClient jdbc;
    public ReportService(JdbcClient jdbc) { this.jdbc = jdbc; }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public PaymentPage payments(LocalDate from, LocalDate to, UUID loan, int page, int size) {
        if (page < 0 || size < 1 || size > 100 || page > 1000000) throw new CalculationException("Неверный номер или размер страницы.");
        var range = range(from, to, loan);
        long count = query("SELECT COUNT(*)", range, "").query(Long.class).single();
        int selectedPage = (int) Math.min(page, Math.max(0, (count - 1) / size));
        var rows = paymentRows(range, size, (long) selectedPage * size);
        return new PaymentPage(rows, count, selectedPage, size);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public String paymentsCsv(LocalDate from, LocalDate to, UUID loan) {
        var range = range(from, to, loan);
        long count = query("SELECT COUNT(*)", range, "").query(Long.class).single();
        if (count > 100000) throw new CalculationException("В периоде больше 100 000 платежей. Сократи период выгрузки.");
        var rows = paymentRows(range, 100000, 0).stream().map(row -> List.of(row.paidOn(), row.loanName(),
                row.debtType(), row.dueDate(), row.amount(), row.principal(), row.interest(), row.balance(), row.installment())).toList();
        return Csv.table(List.of("Дата оплаты", "Долг", "Тип", "По графику", "Платёж", "Основной долг", "Проценты", "Остаток", "Период"), rows);
    }

    private List<PaymentRow> paymentRows(Range range, int size, long offset) {
        return query(PAYMENT_SELECT, range, " ORDER BY dates.paid_on DESC, p.recorded_at DESC, p.id DESC LIMIT :size OFFSET :offset")
                .param("size", size).param("offset", offset)
                .query((rs, row) -> new PaymentRow(rs.getObject(1, UUID.class), rs.getObject(2, UUID.class),
                        rs.getString(3), rs.getString(4), rs.getObject(5, LocalDate.class), rs.getObject(6, LocalDate.class),
                        rs.getBigDecimal(7), rs.getBigDecimal(8), rs.getBigDecimal(9), rs.getBigDecimal(10), rs.getInt(11))).list();
    }

    private JdbcClient.StatementSpec query(String select, Range range, String suffix) {
        return jdbc.sql(select + PAYMENT_FROM + suffix).param("zone", ZoneId.systemDefault().getId())
                .param("from", range.from()).param("end", range.to().plusDays(1)).param("loan", range.loan(), Types.OTHER);
    }

    private Range range(LocalDate from, LocalDate to, UUID loan) {
        LocalDate start = from == null ? YearMonth.now().minusMonths(11).atDay(1) : from;
        LocalDate end = to == null ? LocalDate.now() : to;
        if (start.getYear() < 1900 || end.getYear() > 2200 || start.isAfter(end)
                || ChronoUnit.DAYS.between(start, end) > 3660) {
            throw new CalculationException("Выбери период до 10 лет с 1900 по 2200 год, с окончанием не раньше начала.");
        }
        return new Range(start, end, loan);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public List<MonthRow> months(int year) {
        if (year < 1900 || year > 2200) throw new CalculationException("Выбери год с 1900 по 2200.");
        return jdbc.sql("""
                WITH paid AS (
                    SELECT date_trunc('month', COALESCE(p.paid_on, CAST(p.recorded_at AT TIME ZONE :zone AS date)))::date AS month,
                           SUM(p.amount) AS amount, SUM(p.principal) AS principal, SUM(p.interest) AS interest
                    FROM payments p JOIN loans l ON l.id = p.loan_id
                    WHERE l.deleted_at IS NULL
                      AND COALESCE(p.paid_on, CAST(p.recorded_at AT TIME ZONE :zone AS date)) >= :start
                      AND COALESCE(p.paid_on, CAST(p.recorded_at AT TIME ZONE :zone AS date)) < :end
                    GROUP BY 1
                )
                SELECT months.month::date, CAST(a.actual->>'income' AS numeric), CAST(a.actual->>'expenses' AS numeric),
                       COALESCE(p.amount, 0), COALESCE(p.principal, 0), COALESCE(p.interest, 0)
                FROM generate_series(CAST(:start AS date), CAST(:last AS date), interval '1 month') AS months(month)
                LEFT JOIN paid p ON p.month = months.month::date
                LEFT JOIN budget_actuals a ON a.month = months.month::date
                ORDER BY months.month
                """).param("zone", ZoneId.systemDefault().getId()).param("start", LocalDate.of(year, 1, 1))
                .param("last", LocalDate.of(year, 12, 1)).param("end", LocalDate.of(year + 1, 1, 1))
                .query((rs, row) -> {
                    BigDecimal income = rs.getBigDecimal(2), expenses = rs.getBigDecimal(3), payments = rs.getBigDecimal(4);
                    return new MonthRow(YearMonth.from(rs.getObject(1, LocalDate.class)), income, expenses, payments,
                            rs.getBigDecimal(5), rs.getBigDecimal(6), income == null || expenses == null ? null : income.subtract(expenses).subtract(payments));
                }).list();
    }
}
