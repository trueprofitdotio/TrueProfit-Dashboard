-- ============================================================================
-- Which product a deal is for
--
-- The influencer side has always been about one product, so nothing in the
-- schema said which. It now covers two — TrueProfit and Proveny — and a deal
-- belongs to exactly one of them: the package, the agreed content count and
-- the reported videos are all per-product terms, so the column sits on the
-- deal row and not on the creator. The same creator can hold one deal for
-- each.
--
-- Text with a check, not an enum, matching every other controlled vocabulary
-- in this database (there is not one enum type in `public`). A third product
-- is then one `alter ... drop constraint / add constraint` away rather than a
-- type rewrite, and PostgREST hands the column to the browser as a plain
-- string.
--
-- Every existing row predates Proveny, so the default backfills them all as
-- TrueProfit, which is what they are.
-- ============================================================================

alter table public.collaborations
    add column if not exists product text not null default 'TrueProfit';

do $$
begin
    if not exists (
        select 1 from pg_constraint where conname = 'collaborations_product_check'
    ) then
        alter table public.collaborations
            add constraint collaborations_product_check
            check (product in ('TrueProfit', 'Proveny'));
    end if;
end $$;

comment on column public.collaborations.product is
    'Which product this deal promotes: TrueProfit or Proveny. One product per deal; a creator working on both holds one deal for each.';

-- The progress table and the dashboard both filter on it, and the table is
-- small enough that this index is about intent as much as speed.
create index if not exists collaborations_product_idx
    on public.collaborations (product);
