-- Grant table privileges to authenticated users (per-user isolation is enforced by RLS)
revoke all on public.codm_accounts from anon;
revoke all on public.expenses from anon;
revoke all on public.other_incomes from anon;

grant usage on schema public to authenticated;
grant select, insert, update, delete on public.codm_accounts to authenticated;
grant select, insert, update, delete on public.expenses to authenticated;
grant select, insert, update, delete on public.other_incomes to authenticated;
