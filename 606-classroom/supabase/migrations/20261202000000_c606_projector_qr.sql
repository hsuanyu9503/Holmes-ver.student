-- ═══════════════════════════════════════════════════════════════════════
-- 606 情報局｜近距課堂 — 增補：老師可把報到 QR Code 顯示在大螢幕（集結畫面）
--
-- 已執行過 20261115000000_c606_classroom.sql 的專案，只要再執行本檔即可（可重複執行）。
--   * rooms.show_qr：老師是否把 QR Code 投到大螢幕
--   * public.c606_teacher_qr(房間碼, 教師金鑰, 顯示與否)：切換開關（只限集結階段）
--   * 啟動身分認證時自動收起；畫面資料多一個公開欄位 showQr
-- QR Code 內容就是學生報到網址（含房間碼），本來就是公開給全班掃的資訊。
-- ═══════════════════════════════════════════════════════════════════════

alter table c606_private.rooms add column if not exists show_qr boolean not null default false;

-- 離開集結階段（啟動身分認證）時自動收起 QR Code
create or replace function c606_private.rooms_hide_qr() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.phase = 'lobby' and new.phase <> 'lobby' then new.show_qr := false; end if;
  return new;
end $$;
drop trigger if exists c606_rooms_hide_qr on c606_private.rooms;
create trigger c606_rooms_hide_qr before update of phase on c606_private.rooms
  for each row execute function c606_private.rooms_hide_qr();

create or replace function c606_private.view_public(p_code text) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  rm c606_private.rooms; r c606_private.rounds; v jsonb; spy c606_private.students;
  v_now timestamptz := clock_timestamp(); v_ver bigint; cells text[] := c606_private.cells();
begin
  select * into rm from c606_private.rooms where code = p_code;
  select * into r from c606_private.rounds where room_code = p_code;
  select version into v_ver from public.c606_signals where room_code = p_code;
  v := jsonb_build_object(
    'code', rm.code, 'roundNo', rm.round_no, 'phase', rm.phase,
    'serverNow', c606_private.ms(v_now), 'version', coalesce(v_ver, 0),
    'count', (select count(*) from c606_private.students where room_code = p_code),
    'board', null, 'step', r.step, 'accusedGroup', null, 'ending', null,
    'wakeAt', case when r.reveal_at is not null and v_now < r.reveal_at then c606_private.ms(r.reveal_at) end,
    -- 老師是否把報到 QR Code 投到大螢幕（只在集結階段有效）
    'showQr', rm.phase = 'lobby' and coalesce(rm.show_qr, false));
  if r.room_code is not null and r.card_public then
    v := v || jsonb_build_object('board', jsonb_build_object(
      'title', r.deck_title, 'words', to_jsonb(r.deck_words), 'cols', '["A","B","C"]'::jsonb, 'rows', '[1,2,3]'::jsonb));
  end if;
  if r.room_code is not null and rm.phase in ('guess','ending') then
    v := v || jsonb_build_object('accusedGroup', r.accused_group);
  end if;
  if r.ending_type is not null then
    select * into spy from c606_private.students where id = r.spy_id;
    v := v || jsonb_build_object('ending', c606_private.ending_meta(r.ending_type) || jsonb_build_object(
      'type', r.ending_type,
      'spy', case when spy.id is not null then jsonb_build_object('name', spy.name, 'group', spy.grp) end,
      'spyGroup', (select k::int from jsonb_each_text(r.players) as e(k, val) where val = r.spy_id),
      'secretCode', r.secret_code,
      'secretWord', r.deck_words[array_position(cells, r.secret_code)],
      'guessCode', r.guess_code,
      'guessWord', case when r.guess_code is not null then r.deck_words[array_position(cells, r.guess_code)] end));
  end if;
  return v;
end $$;

create or replace function public.c606_teacher_qr(p_code text, p_key text, p_show boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare rm c606_private.rooms;
begin
  rm := c606_private.load_room(p_code, true);
  if coalesce(p_key, '') = '' or p_key <> rm.teacher_key then perform c606_private.fail('PT403', '教師金鑰錯誤'); end if;
  if coalesce(p_show, false) and rm.phase <> 'lobby' then
    perform c606_private.fail('PT409', '只能在集結階段把 QR Code 顯示在大螢幕');
  end if;
  update c606_private.rooms set show_qr = coalesce(p_show, false) where code = rm.code;
  perform c606_private.touch(rm.code);
  return c606_private.view_teacher(rm.code);
end $$;

revoke all on function c606_private.rooms_hide_qr() from public;
revoke all on function public.c606_teacher_qr(text, text, boolean) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'grant execute on function public.c606_teacher_qr(text, text, boolean) to anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'grant execute on function public.c606_teacher_qr(text, text, boolean) to authenticated'; end if;
end $$;

-- 讓 PostgREST 立即認得新函式
notify pgrst, 'reload schema';
