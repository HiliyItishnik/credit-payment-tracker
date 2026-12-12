package dev.portfolio.credittracker;

import com.microsoft.playwright.Browser;
import com.microsoft.playwright.BrowserType;
import com.microsoft.playwright.Dialog;
import com.microsoft.playwright.Download;
import com.microsoft.playwright.Page;
import com.microsoft.playwright.Playwright;
import dev.portfolio.credittracker.backup.BackupService;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import tools.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.YearMonth;
import java.util.Map;

import static com.microsoft.playwright.assertions.PlaywrightAssertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = "server.address=127.0.0.1")
class TrackerE2E {
    private static final String LOAN = "Кредит на ремонт";
    private static final String PAID_ON = "2025-01-03";

    @Container
    static final PostgreSQLContainer database = new PostgreSQLContainer("postgres:17")
            .withDatabaseName("credit_tracker_e2e_test");

    @DynamicPropertySource
    static void useTestDatabase(DynamicPropertyRegistry properties) {
        properties.add("spring.datasource.url", database::getJdbcUrl);
        properties.add("spring.datasource.username", database::getUsername);
        properties.add("spring.datasource.password", database::getPassword);
    }

    private static Playwright playwright;
    private static Browser browser;
    @LocalServerPort int port;
    @Autowired JdbcTemplate jdbc;
    @Autowired ObjectMapper json;
    private Page page;

    @BeforeAll
    static void startBrowser() {
        playwright = Playwright.create(new Playwright.CreateOptions()
                .setEnv(Map.of("PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD", "1")));
        browser = playwright.chromium().launch(new BrowserType.LaunchOptions().setChannel("chrome"));
    }

    @AfterAll
    static void stopBrowser() {
        if (browser != null) browser.close();
        if (playwright != null) playwright.close();
    }

    @BeforeEach
    void startWithEmptyTracker() {
        assertEquals(database.getDatabaseName(), jdbc.queryForObject("SELECT current_database()", String.class));
        jdbc.execute("TRUNCATE payments, loans, monthly_budget");
        page = browser.newContext().newPage();
        page.navigate("http://127.0.0.1:" + port + "/");
        assertThat(page.locator("#empty")).isVisible();
    }

    @AfterEach
    void closePage() {
        if (page != null) page.context().close();
    }

    @Test
    void paymentAppearsInJournalAndAnnualReportByActualPaymentDate() {
        createLoan(LOAN);
        recordPayment();
        checkReports();
    }

    @Test
    void portfolioDemoMatchesReadme() throws IOException {
        jdbc.execute(Files.readString(Path.of("demo", "R__portfolio.sql")));
        page.reload();
        assertThat(page.locator("#loan-list .loan-nav")).hasCount(3);
        assertThat(page.locator("#loan-name")).hasText("Ремонт квартиры");
        page.locator("#payment-amount").fill("12000");
        page.getByText("Сохранить платёж").click();
        assertThat(page.locator("#balance")).hasText("89 000,00 ₽");
        assertThat(page.locator("#interest-paid")).hasText("1 000,00 ₽");

        page.locator("#tab-early").click();
        page.locator("#extra-monthly").fill("2000");
        page.getByText("Сравнить варианты").click();
        assertThat(page.locator("#interest-saved")).hasText("743,05 ₽");
        assertThat(page.locator("#months-saved")).hasText("2 мес.");

        page.getByText("Бюджет и план").click();
        assertThat(page.locator("#strategy-comparison tbody tr td:last-child"))
                .hasText(new String[]{"9 743,33 ₽", "11 214,72 ₽"});
        page.locator("#calendar-month").fill(YearMonth.now().plusMonths(1).toString());
        page.locator("#calendar-opening").fill("35000");
        page.getByText("Показать календарь").click();
        assertThat(page.locator("#calendar-message")).containsText("К 5 ");
        assertThat(page.locator("#calendar-message")).containsText("не хватит 5 000,00 ₽");
        assertThat(page.locator("#calendar-results tbody tr").nth(1)).containsText("Ремонт квартиры");
        page.locator("#calendar-opening").fill("40000");
        page.getByText("Показать календарь").click();
        assertThat(page.locator("#calendar-message")).hasText("По указанным датам денег хватает.");
    }

    @Test
    void correctionPreviewsHistoryAndScheduleBeforeSaving() {
        createLoan(LOAN);
        recordPayment();
        recordSecondPayment(page);
        page.locator("#tab-history").click();
        page.locator(".edit-payment").first().click();
        page.locator("#correction-amount").fill("15000");
        page.locator("#preview-correction").click();
        assertThat(page.locator("#correction-balance s")).hasText("79 540,87 ₽");
        assertThat(page.locator("#correction-balance strong")).hasText("76 860,00 ₽");
        var second = page.locator("#correction-history tbody tr").nth(1);
        assertThat(second.locator("td:nth-child(3)")).hasText("10 000,00 ₽");
        assertThat(second.locator("td:nth-child(4) strong")).hasText("860,00 ₽");
        page.locator("#correction-future summary").click();
        assertThat(page.locator("#correction-schedule tbody tr:first-child td:nth-child(4) strong"))
                .hasText("768,60 ₽");
        page.locator("#cancel-correction").click();
        page.reload();
        assertThat(page.locator("#balance")).hasText("79 540,87 ₽");

        page.setViewportSize(390, 844);
        page.locator("#tab-history").click();
        page.locator(".edit-payment").first().click();
        page.locator("#correction-date").fill("2024-12-30");
        page.locator("#preview-correction").click();
        assertThat(page.locator("#save-correction")).isVisible();
        assertThat(page.locator("#correction-balance")).hasText("79 540,87 ₽");
        assertThat(page.locator("#correction-future")).isHidden();
        page.locator("#correction-amount").fill("15000");
        assertThat(page.locator("#save-correction")).isHidden();
        page.locator("#preview-correction").click();
        assertThat(page.locator("#correction-balance strong")).hasText("76 860,00 ₽");
        assertEquals(true, page.locator("#correction-dialog").evaluate("el => el.scrollWidth <= el.clientWidth"));
        page.locator("#save-correction").click();
        assertThat(page.locator("#balance")).hasText("76 860,00 ₽");
        page.reload();
        assertThat(page.locator("#balance")).hasText("76 860,00 ₽");
        page.locator("#tab-history").click();
        assertThat(page.locator("#history-table tbody tr:first-child td:nth-child(3)")).hasText("30 дек. 2024 г.");
        assertThat(page.locator("#history-table tbody tr:nth-child(2) td:nth-child(5)")).hasText("860,00 ₽");
    }

    @Test
    void correctionCannotOverwritePaymentAddedInAnotherTab() {
        createLoan(LOAN);
        recordPayment();
        page.locator("#tab-history").click();
        page.locator(".edit-payment").click();
        page.locator("#correction-amount").fill("15000");
        page.locator("#preview-correction").click();
        assertThat(page.locator("#save-correction")).isVisible();
        try (Page other = page.context().newPage()) {
            other.navigate(page.url());
            assertThat(other.locator("#balance")).hasText("88 654,33 ₽");
            recordSecondPayment(other);
        }
        page.locator("#save-correction").click();
        assertThat(page.locator("#correction-error")).containsText("История изменилась");
        assertThat(page.locator("#save-correction")).isHidden();
        page.reload();
        assertThat(page.locator("#balance")).hasText("79 540,87 ₽");
    }

    private void recordSecondPayment(Page tab) {
        tab.locator("#payment-amount").fill("10000");
        tab.locator("#payment-date").fill("2025-02-02");
        tab.getByText("Сохранить платёж").click();
        assertThat(tab.locator("#history-count")).hasText("2");
        assertThat(tab.locator("#balance")).hasText("79 540,87 ₽");
    }

    @Test
    void downloadedBackupRestoresPaymentAndReplacesLaterChanges(@TempDir Path downloads) {
        createLoan(LOAN);
        recordPayment();
        page.getByText("Резервная копия").click();
        Download download = page.waitForDownload(() -> page.getByText("Скачать полную копию").click());
        assertTrue(download.suggestedFilename().endsWith(".json"));
        Path file = downloads.resolve("backup.json");
        download.saveAs(file);
        var backup = json.readValue(file.toFile(), BackupService.Backup.class);
        var loans = backup.data().get("loans");
        var payments = backup.data().get("payments");
        assertEquals(1, loans.size());
        assertEquals(LOAN, loans.getFirst().get("name"));
        assertEquals(1, payments.size());
        assertEquals(loans.getFirst().get("id"), payments.getFirst().get("loan_id"));
        assertEquals(PAID_ON, payments.getFirst().get("paid_on"));

        page.getByText("← К долгам").click();
        page.locator("#tab-history").click();
        page.onceDialog(Dialog::accept);
        page.locator("#undo-payment").click();
        assertThat(page.locator("#history-count")).hasText("0");
        assertThat(page.locator("#balance")).hasText("100 000,00 ₽");
        createLoan("Долг после экспорта");

        page.getByText("Резервная копия").click();
        Download current = page.waitForDownload(() -> page.getByText("Скачать полную копию").click());
        current.saveAs(downloads.resolve("before-restore.json"));
        page.locator("#backup-file").setInputFiles(file);
        page.getByText("Проверить файл").click();
        assertThat(page.locator("#backup-summary tr:has-text('Долги') td")).hasText(new String[]{"Долги", "2", "1"});
        assertThat(page.locator("#backup-summary tr:has-text('Платежи') td")).hasText(new String[]{"Платежи", "0", "1"});
        assertThat(page.locator("#backup-restore-button")).isDisabled();
        page.locator("#backup-acknowledge").check();
        page.locator("#backup-restore-button").click();

        assertThat(page.locator("#loan-name")).hasText(LOAN);
        assertThat(page.locator("#loan-list .loan-nav")).hasCount(1);
        assertThat(page.locator("#balance")).hasText("88 654,33 ₽");
        page.locator("#tab-history").click();
        assertThat(page.locator("#history-table tbody td")).hasText(new String[]{
                "1", "31 дек. 2024 г.", "3 янв. 2025 г.", "12 345,67 ₽", "1 000,00 ₽", "11 345,67 ₽", "88 654,33 ₽", "Исправить"
        });
        checkReports();
    }

    private void createLoan(String name) {
        page.locator(".page-heading .open-create").click();
        page.locator("#new-name").fill(name);
        page.locator("#new-principal").fill("100000");
        page.locator("#new-rate").fill("12");
        page.locator("#new-monthly").fill("10000");
        page.locator("#new-date").fill("2024-12-31");
        page.locator("#create-form button[type=submit]").click();
        assertThat(page.locator("#loan-name")).hasText(name);
        assertThat(page.locator("#balance")).hasText("100 000,00 ₽");
    }

    private void recordPayment() {
        page.locator("#payment-amount").fill("12345,67");
        page.locator("#payment-date").fill(PAID_ON);
        page.getByText("Сохранить платёж").click();
        assertThat(page.locator("#history-count")).hasText("1");
        assertThat(page.locator("#balance")).hasText("88 654,33 ₽");
    }

    private void checkReports() {
        page.getByText("Журнал и отчёты").click();
        assertThat(page.locator("#journal-table")).isVisible();
        page.locator("#journal-from").fill(PAID_ON);
        page.locator("#journal-to").fill(PAID_ON);
        page.locator("#journal-form button[type=submit]").click();
        assertThat(page.locator("#journal-table tbody tr")).isVisible();
        assertThat(page.locator("#journal-table tbody td")).hasText(new String[]{
                "3 янв. 2025 г.", LOAN, "31 дек. 2024 г.", "12 345,67 ₽", "11 345,67 ₽", "1 000,00 ₽", "88 654,33 ₽"
        });
        page.locator("#annual-year").fill("2025");
        page.locator("#annual-form button[type=submit]").click();
        assertThat(page.locator("#annual-totals")).isVisible();
        assertThat(page.locator("#annual-paid")).hasText("12 345,67 ₽");
        assertThat(page.locator("#annual-principal")).hasText("11 345,67 ₽");
        assertThat(page.locator("#annual-interest")).hasText("1 000,00 ₽");
    }
}
