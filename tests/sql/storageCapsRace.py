"""Race many real inserts against one account's storage cap on a disposable LOCAL Supabase database.

Needs 20261228100000_storage_caps.sql applied. Each insert runs in its own psql
connection as the signed-in account and commits a moment later, so they overlap
and none sees the others' rows. Exactly as many as fit are saved. Restores the cap and removes its
fixtures afterwards.

    HYPER_TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
      python3 tests/sql/storageCapsRace.py
"""
import os
import subprocess
from concurrent.futures import ThreadPoolExecutor

URL = os.environ.get("HYPER_TEST_DATABASE_URL", "postgresql://postgres:postgres@127.0.0.1:54322/postgres")
PSQL = ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", URL]
ACCOUNT = "a0000000-0000-4000-8000-0000000000ca"
CLAIMS = f'{{"sub":"{ACCOUNT}","role":"authenticated"}}'
CAP = 5


def sql(statement):
    return subprocess.check_output(PSQL + ["-c", statement], text=True).strip()


def insert(number):
    """True when saved, False when the cap refused it. Anything else fails the test."""
    result = subprocess.run(PSQL + ["-c", f"""
        BEGIN;
        SELECT set_config('request.jwt.claims', '{CLAIMS}', TRUE);
        SET LOCAL ROLE authenticated;
        INSERT INTO public.foods (name, calories, protein, carbs, fat) VALUES ('Race {number}', 1, 1, 1, 1);
        SELECT pg_sleep(0.3);
        COMMIT;"""], text=True, capture_output=True)
    if result.returncode == 0:
        return True
    assert "reached its storage limit for foods" in result.stderr, result.stderr
    return False


def cleanup():
    sql(f"DELETE FROM auth.users WHERE id = '{ACCOUNT}'")


mode = sql("SELECT signup_mode FROM public.app_config WHERE id")
cap = sql("SELECT max_rows FROM public.storage_caps WHERE table_name = 'foods'")
cleanup()
try:
    sql("UPDATE public.app_config SET signup_mode = 'open'")
    sql(f"INSERT INTO auth.users (id, email) VALUES ('{ACCOUNT}', 'caps.race@example.com')")
    sql(f"UPDATE public.storage_caps SET max_rows = {CAP} WHERE table_name = 'foods'")
    with ThreadPoolExecutor(max_workers=20) as pool:
        saved = list(pool.map(insert, range(20)))
    stored = int(sql(f"SELECT count(*) FROM public.foods WHERE user_id = '{ACCOUNT}'"))
    assert saved.count(True) == CAP, saved
    assert stored == CAP, stored
    print(f"PASS: 20 inserts at once, {stored} saved and {saved.count(False)} refused at a cap of {CAP}")
finally:
    sql(f"UPDATE public.storage_caps SET max_rows = {cap} WHERE table_name = 'foods'")
    sql(f"UPDATE public.app_config SET signup_mode = '{mode}'")
    cleanup()
