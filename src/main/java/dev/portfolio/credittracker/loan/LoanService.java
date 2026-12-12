package dev.portfolio.credittracker.loan;

import dev.portfolio.credittracker.api.ApiException;
import dev.portfolio.credittracker.api.LoanDtos.*;
import dev.portfolio.credittracker.domain.AmortizationCalculator;
import dev.portfolio.credittracker.domain.CalculationException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.annotation.Isolation;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;
import static dev.portfolio.credittracker.domain.AmortizationCalculator.ZERO;

@Service
public class LoanService {
    private final LoanRepository loans;
    private final PaymentRepository payments;
    private final AmortizationCalculator calculator;

    public LoanService(LoanRepository loans, PaymentRepository payments, AmortizationCalculator calculator) {
        this.loans = loans;
        this.payments = payments;
        this.calculator = calculator;
    }

    @Transactional
    public LoanDetail create(CreateLoan request) {
        validateCreate(request);
        Loan loan = new Loan(request.name(), request.principal().setScale(2),
                request.debtType() == DebtType.MICROLOAN ? ZERO : request.annualRate(),
                request.monthlyPayment().setScale(2), request.firstPaymentDate(), request.debtType(),
                request.creditLimit(), request.dailyRate(), request.interestStartDate());
        return detail(loans.save(loan), List.of());
    }

    public void validateCreate(CreateLoan request) {
        if (request.firstPaymentDate().isBefore(LocalDate.of(1900, 1, 1))
                || request.firstPaymentDate().isAfter(LocalDate.of(2200, 12, 31))) {
            throw new CalculationException("Дата первого платежа должна быть между 1900 и 2200 годом.");
        }
        validateType(request);
        var terms = new AmortizationCalculator.Terms(request.principal(),
                request.debtType() == DebtType.MICROLOAN ? ZERO : request.annualRate(), request.monthlyPayment(),
                request.firstPaymentDate(), request.dailyRate(), request.interestStartDate());
        calculator.plan(terms, request.principal(), 0, ZERO, ZERO);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public List<LoanSummary> list() {
        return summaries(loans.findByDeletedAtIsNullOrderByCreatedAtAsc());
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public List<LoanSummary> trash() {
        return summaries(loans.findByDeletedAtIsNotNullOrderByDeletedAtDesc());
    }

    private List<LoanSummary> summaries(List<Loan> records) {
        var latest = payments.findLatestForAllLoans().stream()
                .collect(Collectors.toMap(PaymentRepository.LatestPayment::getLoanId, payment -> payment));
        return records.stream().map(loan -> {
            var payment = latest.get(loan.getId());
            BigDecimal balance = payment == null ? loan.getPrincipal() : payment.getBalance();
            return new LoanSummary(loan.getId(), loan.getName(), loan.getPrincipal(), balance, loan.getAnnualRate(), loan.getDebtType(), loan.getDeletedAt());
        }).toList();
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public LoanDetail get(UUID id) {
        return detail(find(id), history(id));
    }

    @Transactional(readOnly = true)
    public Forecast forecast(UUID id, BigDecimal extraMonthly, BigDecimal oneTimeExtra) {
        Loan loan = find(id);
        List<Payment> history = history(id);
        BigDecimal balance = balance(loan, history);
        var baseline = calculator.plan(loan.terms(), balance, history.size(), ZERO, ZERO);
        var scenario = calculator.plan(loan.terms(), balance, history.size(), extraMonthly, oneTimeExtra);
        return new Forecast(baseline, scenario, baseline.totalInterest().subtract(scenario.totalInterest()),
                baseline.months() - scenario.months());
    }

    @Transactional
    public PaymentView record(UUID id, RecordPayment request) {
        // Serialize mutations for this loan. Different loans can still be updated independently.
        Loan loan = loans.findLockedById(id).orElseThrow(this::notFound);
        var existing = payments.findByLoanIdAndRequestId(id, request.requestId());
        if (existing.isPresent()) {
            if (existing.get().getAmount().compareTo(request.amount()) != 0
                    || request.paidOn() != null && !request.paidOn().equals(existing.get().getPaidOn())) {
                throw new ApiException(HttpStatus.CONFLICT, "Этот requestId уже использован для другой суммы или даты.");
            }
            return view(existing.get());
        }
        List<Payment> history = history(id);
        var split = calculator.splitPayment(loan.terms(), balance(loan, history), history.size(), request.amount());
        validatePaymentDate(request.paidOn());
        return view(payments.saveAndFlush(new Payment(loan, request.requestId(), history.size() + 1, split, request.paidOn())));
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public CorrectionPreview previewCorrection(UUID id, UUID paymentId, CorrectPayment request) {
        Loan loan = find(id);
        var history = history(id);
        var changes = recalculate(loan, history, paymentId, request);
        var previousBalance = history.getLast().getBalance();
        var balance = changes.getLast().after().balance();
        // Both schedules must use the same snapshot, even if another tab records a payment.
        AmortizationCalculator.Plan previousForecast;
        try {
            previousForecast = calculator.plan(loan.terms(), previousBalance, history.size(), ZERO, ZERO);
        } catch (CalculationException ex) {
            // A correction may make a previously unavailable schedule possible.
            previousForecast = null;
        }
        try {
            var forecast = calculator.plan(loan.terms(), balance, history.size(), ZERO, ZERO);
            return new CorrectionPreview(changes, previousBalance, balance, previousForecast, forecast, null);
        } catch (CalculationException ex) {
            // A valid recorded history can still have an insufficient future monthly payment.
            return new CorrectionPreview(changes, previousBalance, balance, previousForecast, null, ex.getMessage());
        }
    }

    @Transactional
    public void correctPayment(UUID id, UUID paymentId, CorrectPayment request) {
        Loan loan = loans.findLockedById(id).orElseThrow(this::notFound);
        var history = history(id);
        var changes = recalculate(loan, history, paymentId, request);
        for (var change : changes) {
            history.get(change.before().number() - 1).correct(change.after(), change.paidOn());
        }
    }

    private List<PaymentChange> recalculate(Loan loan, List<Payment> history, UUID paymentId, CorrectPayment request) {
        validatePaymentDate(request.paidOn());
        if (!historyRevision(loan, history).equals(request.historyRevision())) {
            throw new ApiException(HttpStatus.CONFLICT, "История изменилась. Обнови страницу и повтори расчёт.");
        }
        Payment edited = history.stream().filter(payment -> payment.getId().equals(paymentId)).findFirst()
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Платёж не найден в истории этого долга."));
        if (edited.getAmount().compareTo(request.amount()) == 0 && edited.getPaidOn().equals(request.paidOn())) {
            throw new CalculationException("Измени сумму или дату оплаты.");
        }

        int start = edited.getInstallmentNumber() - 1;
        BigDecimal balance = start == 0 ? loan.getPrincipal() : history.get(start - 1).getBalance();
        var terms = loan.terms();
        var changes = new ArrayList<PaymentChange>();
        for (int index = start; index < history.size(); index++) {
            var payment = history.get(index);
            var amount = index == start ? request.amount() : payment.getAmount();
            var paidOn = index == start ? request.paidOn() : payment.getPaidOn();
            try {
                var split = calculator.splitPayment(terms, balance, index, amount);
                changes.add(new PaymentChange(view(payment), paidOn, split));
                balance = split.balance();
            } catch (CalculationException ex) {
                throw new CalculationException("Платёж №" + payment.getInstallmentNumber() + ". " + ex.getMessage());
            }
        }
        return changes;
    }

    private void validatePaymentDate(LocalDate date) {
        if (date != null && date.getYear() < 1900) {
            throw new CalculationException("Дата оплаты должна быть не раньше 1900 года.");
        }
    }

    // Loan.version alone does not change on payment insert, correction or undo.
    private UUID historyRevision(Loan loan, List<Payment> history) {
        var key = new StringBuilder().append(loan.getId()).append(':').append(loan.getVersion());
        for (var payment : history) {
            key.append('|').append(payment.getId()).append(':').append(payment.getAmount())
                    .append(':').append(payment.getPaidOn());
        }
        return UUID.nameUUIDFromBytes(key.toString().getBytes(StandardCharsets.UTF_8));
    }

    @Transactional
    public void delete(UUID id) {
        loans.findLockedById(id).ifPresent(Loan::moveToTrash);
    }

    @Transactional
    public void restore(UUID id) {
        loans.findLockedIncludingDeletedById(id).orElseThrow(this::notFound).restore();
    }

    @Transactional
    public LoanDetail updateDetails(UUID id, UpdateDetails request) {
        Loan loan = loans.findLockedById(id).orElseThrow(this::notFound);
        if (loan.getVersion() != request.version()) throw new ApiException(HttpStatus.CONFLICT, "Долг уже изменён. Обнови данные перед редактированием.");
        loan.updateDetails(request.name(), request.notes());
        loans.saveAndFlush(loan);
        return detail(loan, history(id));
    }

    @Transactional
    public void undo(UUID id, UUID paymentId) {
        loans.findLockedById(id).orElseThrow(this::notFound);
        Payment last = payments.findFirstByLoanIdOrderByInstallmentNumberDesc(id)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "История платежей пуста."));
        if (!last.getId().equals(paymentId)) {
            throw new ApiException(HttpStatus.CONFLICT, "Можно отменить только последний платёж. Обнови историю.");
        }
        payments.delete(last);
    }

    private Loan find(UUID id) { return loans.findByIdAndDeletedAtIsNull(id).orElseThrow(this::notFound); }
    private void validateType(CreateLoan request) {
        if (request.debtType() == DebtType.MICROLOAN) {
            if (request.dailyRate() == null || request.interestStartDate() == null) {
                throw new CalculationException("Для микрозайма укажи дневную ставку и дату начала начисления процентов.");
            }
            if (request.interestStartDate().isBefore(LocalDate.of(1900, 1, 1))
                    || !request.interestStartDate().isBefore(request.firstPaymentDate())) {
                throw new CalculationException("Начало начисления процентов должно быть не раньше 1900 года и раньше первого платежа.");
            }
            if (request.annualRate() != null && request.annualRate().signum() != 0) {
                throw new CalculationException("Для микрозайма используй дневную ставку вместо годовой.");
            }
        } else {
            if (request.annualRate() == null) throw new CalculationException("Укажи годовую ставку.");
            if (request.dailyRate() != null || request.interestStartDate() != null) {
                throw new CalculationException("Дневная ставка и начало начисления доступны только для микрозайма.");
            }
        }
        if (request.debtType() == DebtType.CREDIT_CARD) {
            if (request.creditLimit() == null || request.creditLimit().compareTo(request.principal()) < 0) {
                throw new CalculationException("Кредитный лимит должен быть не меньше текущего долга по карте.");
            }
        } else if (request.creditLimit() != null) {
            throw new CalculationException("Кредитный лимит доступен только для кредитной карты.");
        }
    }
    private ApiException notFound() { return new ApiException(HttpStatus.NOT_FOUND, "Кредит не найден."); }
    private List<Payment> history(UUID id) { return payments.findByLoanIdOrderByInstallmentNumberAsc(id); }
    private BigDecimal balance(Loan loan, List<Payment> history) {
        return history.isEmpty() ? loan.getPrincipal() : history.getLast().getBalance();
    }
    private LoanDetail detail(Loan loan, List<Payment> history) {
        BigDecimal balance = balance(loan, history);
        BigDecimal interestPaid = history.stream().map(Payment::getInterest).reduce(ZERO, BigDecimal::add);
        BigDecimal totalPaid = history.stream().map(Payment::getAmount).reduce(ZERO, BigDecimal::add);
        boolean paidOff = balance.signum() == 0;
        BigDecimal fee = paidOff ? ZERO : calculator.interest(loan.terms(), balance, history.size());
        BigDecimal maximum = balance.add(fee);
        return new LoanDetail(loan.getId(), loan.getName(), loan.getPrincipal(), loan.getAnnualRate(),
                loan.getMonthlyPayment(), loan.getFirstPaymentDate(), balance, loan.getPrincipal().subtract(balance),
                interestPaid, totalPaid, paidOff,
                paidOff ? null : loan.getFirstPaymentDate().plusMonths(history.size()), fee,
                loan.getMonthlyPayment().min(maximum), maximum, history.stream().map(this::view).toList(),
                loan.getDebtType(), loan.getCreditLimit(),
                loan.getCreditLimit() == null ? null : loan.getCreditLimit().subtract(balance),
                loan.getDailyRate(), loan.getInterestStartDate(), loan.getNotes(), loan.getVersion(),
                historyRevision(loan, history));
    }
    private PaymentView view(Payment p) {
        return new PaymentView(p.getId(), p.getInstallmentNumber(), p.getDueDate(), p.getAmount(),
                p.getInterest(), p.getPrincipal(), p.getBalance(), p.getRecordedAt(), p.getPaidOn());
    }
}
