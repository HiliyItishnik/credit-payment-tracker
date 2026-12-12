-- Loaded only by compose.demo.yaml and the browser test. Never replace existing data.
DO $$
DECLARE
    month_start date := date_trunc('month', CURRENT_DATE)::date;
    previous_month date := (month_start - interval '1 month')::date;
    card_id uuid := gen_random_uuid();
BEGIN
    IF current_database() NOT IN ('credit_tracker_demo', 'credit_tracker_e2e_test')
        OR EXISTS (SELECT FROM loans) OR EXISTS (SELECT FROM monthly_budget) THEN
        RAISE EXCEPTION 'Portfolio demo requires an empty demo database';
    END IF;

    INSERT INTO loans (id, name, principal, annual_rate, monthly_payment, first_payment_date,
                       created_at, debt_type, credit_limit)
    VALUES
        (gen_random_uuid(), 'Ремонт квартиры', 100000, 12, 10000, month_start + 4,
         previous_month, 'LOAN', NULL),
        (card_id, 'Карта для покупок', 70000, 36, 5000, previous_month + 22,
         previous_month + 1, 'CREDIT_CARD', 100000),
        (gen_random_uuid(), 'Ноутбук', 25000, 9, 3000, month_start + 17,
         previous_month + 2, 'LOAN', NULL);

    -- The card payment was made one day before the scheduled date.
    INSERT INTO payments (id, loan_id, request_id, installment_number, due_date, paid_on,
                          amount, interest, principal, balance, recorded_at)
    VALUES (gen_random_uuid(), card_id, gen_random_uuid(), 1, previous_month + 22,
            previous_month + 21, 7100, 2100, 5000, 65000, previous_month + 22);

    INSERT INTO monthly_budget (id, entries, version)
    VALUES (1, '{
        "incomes": [
            {"id":"117b16ec-e875-485c-a115-d9d2ec6c976d","name":"Зарплата","amount":85000,"day":10}
        ],
        "expenses": [
            {"id":"7bd0ea70-8113-4100-b06b-8214c1ccfe30","name":"Аренда","amount":30000,"day":3},
            {"id":"af8f61c7-8eba-43b6-9c31-e40f6c157aeb","name":"Продукты и транспорт","amount":25000,"day":15}
        ]
    }', 1);
END $$;
