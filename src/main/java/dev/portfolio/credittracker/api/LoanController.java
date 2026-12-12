package dev.portfolio.credittracker.api;

import dev.portfolio.credittracker.api.LoanDtos.*;
import dev.portfolio.credittracker.loan.LoanService;
import jakarta.validation.Valid;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import java.math.BigDecimal;
import java.net.URI;
import java.util.List;
import java.util.UUID;
import dev.portfolio.credittracker.reports.Csv;
import org.springframework.http.HttpHeaders;

@RestController
@RequestMapping("/api/loans")
public class LoanController {
    private final LoanService service;
    public LoanController(LoanService service) { this.service = service; }

    @GetMapping
    public List<LoanSummary> list() { return service.list(); }

    @GetMapping("/trash")
    public List<LoanSummary> trash() { return service.trash(); }

    @PostMapping("/{id}/restore")
    public ResponseEntity<Void> restore(@PathVariable UUID id) {
        service.restore(id);
        return ResponseEntity.noContent().build();
    }

    @PutMapping("/{id}/details")
    public LoanDetail updateDetails(@PathVariable UUID id, @Valid @RequestBody UpdateDetails request) {
        return service.updateDetails(id, request);
    }

    @PostMapping(consumes = "application/json")
    public ResponseEntity<LoanDetail> create(@Valid @RequestBody CreateLoan request) {
        LoanDetail loan = service.create(request);
        return ResponseEntity.created(URI.create("/api/loans/" + loan.id())).body(loan);
    }

    @GetMapping("/{id}")
    public LoanDetail get(@PathVariable UUID id) { return service.get(id); }

    @GetMapping("/{id}/forecast")
    public Forecast forecast(@PathVariable UUID id,
                             @RequestParam(defaultValue = "0") BigDecimal extraMonthly,
                             @RequestParam(defaultValue = "0") BigDecimal oneTimeExtra) {
        return service.forecast(id, extraMonthly, oneTimeExtra);
    }

    @PostMapping(value = "/{id}/payments", consumes = "application/json")
    public ResponseEntity<PaymentView> record(@PathVariable UUID id, @Valid @RequestBody RecordPayment request) {
        PaymentView payment = service.record(id, request);
        return ResponseEntity.status(201).body(payment);
    }

    @PostMapping("/{id}/payments/{paymentId}/preview")
    public CorrectionPreview previewCorrection(@PathVariable UUID id, @PathVariable UUID paymentId,
                                               @Valid @RequestBody CorrectPayment request) {
        return service.previewCorrection(id, paymentId, request);
    }

    @PutMapping("/{id}/payments/{paymentId}")
    public ResponseEntity<Void> correctPayment(@PathVariable UUID id, @PathVariable UUID paymentId,
                                               @Valid @RequestBody CorrectPayment request) {
        service.correctPayment(id, paymentId, request);
        return ResponseEntity.noContent().build();
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<Void> delete(@PathVariable UUID id) {
        service.delete(id);
        return ResponseEntity.noContent().build();
    }

    @DeleteMapping("/{id}/payments/{paymentId}")
    public ResponseEntity<Void> undo(@PathVariable UUID id, @PathVariable UUID paymentId) {
        service.undo(id, paymentId);
        return ResponseEntity.noContent().build();
    }

    @GetMapping(value = "/{id}/schedule.csv", produces = "text/csv;charset=UTF-8")
    public ResponseEntity<String> scheduleCsv(@PathVariable UUID id,
            @RequestParam(defaultValue = "0") BigDecimal extraMonthly, @RequestParam(defaultValue = "0") BigDecimal oneTimeExtra) {
        var rows = service.forecast(id, extraMonthly, oneTimeExtra).scenario().rows().stream()
                .map(row -> List.of(row.number(), row.date(), row.openingBalance(), row.payment(), row.interest(), row.principal(), row.balance())).toList();
        return csv("schedule-" + id + ".csv", Csv.table(List.of("Период", "Дата", "Долг на начало", "Платёж", "Проценты", "Основной долг", "Остаток"), rows));
    }

    @GetMapping(value = "/{id}/history.csv", produces = "text/csv;charset=UTF-8")
    public ResponseEntity<String> historyCsv(@PathVariable UUID id) {
        var rows = service.get(id).payments().stream().map(row -> List.of(row.number(), row.date(), row.paidOn(),
                row.amount(), row.interest(), row.principal(), row.balance())).toList();
        return csv("history-" + id + ".csv", Csv.table(List.of("Период", "По графику", "Дата оплаты", "Платёж", "Проценты", "Основной долг", "Остаток"), rows));
    }

    private ResponseEntity<String> csv(String name, String body) {
        return ResponseEntity.ok().header(HttpHeaders.CACHE_CONTROL, "no-store")
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=" + name).body(body);
    }
}
