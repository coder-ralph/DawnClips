-- ---------------------------------------------------------------------------
-- DawnClips Phase 22: tags keep the capitalisation and spacing they were written with
--
-- Until now a custom tag was stored as a lowercase slug ("MLBBMemories" -> "mlbbmemories") and shown title-cased with
-- spaces ("Dawnclips Update"). From now on clips.hero_tags holds the text exactly as written ("MLBBMemories",
-- "Dawn Clips Update", "Dawn-Clips-Update"); hero tags are still the hero id ("terizla", "lapu-lapu").
--
--   * clips.hero_tag_keys is the same list lower-cased (generated, so it can never drift). Everything that matches or
--     counts tags (related clips, trending, explore search and filters) uses it, so "FanArt" and "fanart" are one tag.
--   * edit_clip accepts letters, numbers, spaces and hyphens, and rejects two tags that differ only by case.
--   * Tags saved before this phase are rewritten ONCE, to the text they were already shown as ("exp-lane" ->
--     "Exp Lane"); hero ids are left alone. Their original capitalisation was never stored, so it cannot be restored:
--     editing the post and typing the tag again keeps the exact text from then on.
--
-- Additive and safe to run again (the rewrite only runs the first time, while hero_tag_keys does not exist yet).
-- Run it in the Supabase SQL editor BEFORE deploying the code that goes with it.
-- ---------------------------------------------------------------------------

create or replace function public.tag_keys(tags text[])
returns text[]
language sql
immutable
parallel safe
set search_path = public
as $$
  select coalesce(array_agg(lower(x.t) order by x.ord), '{}'::text[])
  from unnest(tags) with ordinality as x(t, ord)
$$;

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'clips' and column_name = 'hero_tag_keys'
  ) then
    update public.clips c
    set hero_tags = (
      select array_agg(
        case
          when x.t = any (array[
    'tigreal', 'akai', 'franco', 'minotaur', 'lolita', 'johnson', 'grock', 'hylos',
    'uranus', 'belerick', 'khufra', 'baxia', 'atlas', 'gloo', 'edith', 'fredrinn',
    'chip', 'balmond', 'alucard', 'bane', 'zilong', 'freya', 'chou', 'sun',
    'alpha', 'ruby', 'hilda', 'lapu-lapu', 'jawhead', 'martis', 'aldous', 'leomord',
    'thamuz', 'minsitthar', 'badang', 'guinevere', 'terizla', 'x-borg', 'dyroth', 'silvanna',
    'yu-zhong', 'khaleed', 'paquito', 'phoveus', 'aulus', 'yin', 'julian', 'arlott',
    'cici', 'saber', 'karina', 'fanny', 'hayabusa', 'natalia', 'lancelot', 'gusion',
    'helcurt', 'selena', 'hanzo', 'kadita', 'ling', 'benedetta', 'aamon', 'joy',
    'nolan', 'alice', 'nana', 'eudora', 'gord', 'kagura', 'cyclops', 'vexana',
    'aurora', 'harley', 'odette', 'zhask', 'pharsa', 'valir', 'change', 'lunox',
    'harith', 'esmeralda', 'lylia', 'cecilion', 'luo-yi', 'yve', 'xavier', 'novaria',
    'miya', 'bruno', 'clint', 'layla', 'moskov', 'yi-sun-shin', 'lesley', 'karrie',
    'irithel', 'hanabi', 'claude', 'granger', 'wanwan', 'brody', 'beatrix', 'natan',
    'melissa', 'ixia', 'rafaela', 'diggie', 'estes', 'angela', 'faramis', 'mathilda',
    'floryn', 'carmilla', 'kaja'
          ]) then x.t
          else initcap(replace(x.t, '-', ' '))
        end
        order by x.ord
      )
      from unnest(c.hero_tags) with ordinality as x(t, ord)
    )
    where exists (
      select 1 from unnest(c.hero_tags) as y(t) where y.t ~ '^[a-z0-9-]+$'
    );

    alter table public.clips
      add column hero_tag_keys text[] generated always as (public.tag_keys(hero_tags)) stored;
  end if;
end;
$$;

create index if not exists clips_hero_tag_keys_gin on public.clips using gin (hero_tag_keys);

create or replace function public.related_clips(target uuid, page_limit integer default 6)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  tags text[];
  lim integer := least(greatest(coalesce(page_limit, 6), 1), 12);
  items jsonb := '[]'::jsonb;
  rec record;
begin
  select hero_tag_keys into tags from public.clips where id = target;
  for rec in
    select
      c.id,
      c.title,
      c.hero_tags,
      c.views_count,
      c.created_at,
      p.username,
      p.display_name,
      p.avatar_url
    from public.clips c
    join public.profiles p on p.id = c.user_id
    where c.id <> target
      and c.kind = 'video'
      and c.status = 'published'
      and c.visibility = 'public'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and (viewer is null or not public.users_are_blocked(c.user_id, viewer))
      and (viewer is null or not exists (
        select 1 from public.profile_controls pc
        where pc.owner_id = viewer and pc.target_id = c.user_id and pc.kind = 'mute'
      ))
      and exists (
        select 1 from public.profile_settings s
        where s.profile_id = c.user_id and s.show_highlights
      )
    order by
      case when tags is not null and c.hero_tag_keys && tags then 0 else 1 end,
      c.created_at desc
    limit lim
  loop
    items := items || jsonb_build_array(jsonb_build_object(
      'id', rec.id,
      'title', rec.title,
      'hero_tags', rec.hero_tags,
      'views_count', rec.views_count,
      'created_at', rec.created_at,
      'username', rec.username,
      'display_name', rec.display_name,
      'avatar_url', rec.avatar_url
    ));
  end loop;
  return items;
end;
$$;

create or replace function public.trending_sidebar()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  heroes jsonb;
  creators jsonb;
begin
  select coalesce(jsonb_agg(row_to_json(h)), '[]'::jsonb) into heroes
  from (
    select mode() within group (order by tag) as hero_id, count(*) as clip_count
    from public.clips c
    join public.profiles p on p.id = c.user_id
    join public.profile_settings s on s.profile_id = p.id
    cross join lateral unnest(c.hero_tags) as tag
    where c.status = 'published'
      and c.kind = 'video'
      and c.visibility = 'public'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and s.show_highlights
      and (viewer is null or not public.users_are_blocked(c.user_id, viewer))
      and c.created_at > now() - interval '7 days'
    group by lower(tag)
    order by count(*) desc, lower(tag)
    limit 8
  ) h;

  select coalesce(jsonb_agg(row_to_json(cr)), '[]'::jsonb) into creators
  from (
    select p.username, p.display_name, p.avatar_url, count(*) as clip_count
    from public.clips c
    join public.profiles p on p.id = c.user_id
    join public.profile_settings s on s.profile_id = p.id
    where c.status = 'published'
      and c.kind = 'video'
      and c.visibility = 'public'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and s.show_highlights
      and (viewer is null or not public.users_are_blocked(c.user_id, viewer))
      and (viewer is null or not exists (
        select 1 from public.profile_controls pc
        where pc.owner_id = viewer and pc.target_id = c.user_id and pc.kind = 'mute'
      ))
      and c.created_at > now() - interval '7 days'
    group by p.username, p.display_name, p.avatar_url
    order by count(*) desc, p.username
    limit 5
  ) cr;

  return jsonb_build_object('heroes', heroes, 'creators', creators);
end;
$$;

create or replace function public.explore_search(query text default null, tags text[] default null, page_limit integer default 18)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  needle text := nullif(left(btrim(coalesce(query, '')), 80), '');
  safe_tags text[] := coalesce((
    select array_agg(u.t) from (
      select distinct lower(x.t) as t from unnest(coalesce(tags, '{}'::text[])) as x(t)
      where lower(x.t) ~ '^[a-z0-9 -]{1,40}$'
      limit 60
    ) u
  ), '{}'::text[]);
  tag_needle text := nullif(left(regexp_replace(lower(coalesce(query, '')), '[^a-z0-9]+', '', 'g'), 40), '');
  has_query boolean;
  lim integer := least(greatest(coalesce(page_limit, 18), 1), 30);
  found_clips jsonb;
  found_players jsonb := '[]'::jsonb;
begin
  if needle is not null then
    needle := replace(replace(needle, '%', ''), '_', '');
    needle := nullif(needle, '');
  end if;
  has_query := needle is not null or array_length(safe_tags, 1) is not null;

  select coalesce(jsonb_agg(public.clip_row_json(c, p) order by r.ord), '[]'::jsonb)
  into found_clips
  from (
    select
      c.id,
      row_number() over (
        order by (c.hero_tag_keys && safe_tags) desc,
          case when has_query then null else (c.likes_count * 3 + c.comments_count * 5 + c.views_count) end desc nulls last,
          c.created_at desc
      ) as ord
    from public.clips c
    join public.profiles p on p.id = c.user_id
    join public.profile_settings s on s.profile_id = p.id
    where c.status = 'published'
      and c.visibility = 'public'
      and p.deleted_at is null
      and p.deletion_status = 'active'
      and (case when c.kind = 'photo' then s.show_posts else s.show_highlights end)
      and (viewer is null or not public.users_are_blocked(viewer, c.user_id))
      and (
        not has_query
        or (c.hero_tag_keys && safe_tags)
        or (
          tag_needle is not null and exists (
            select 1 from unnest(c.hero_tags) as x(t) where regexp_replace(lower(x.t), '[^a-z0-9]+', '', 'g') like '%' || tag_needle || '%'
          )
        )
        or (
          needle is not null and (
            c.title ilike '%' || needle || '%'
            or c.description ilike '%' || needle || '%'
            or p.username ilike '%' || needle || '%'
            or p.display_name ilike '%' || needle || '%'
          )
        )
      )
    order by 2
    limit lim
  ) r
  join public.clips c on c.id = r.id
  join public.profiles p on p.id = c.user_id;

  if needle is not null then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id,
      'username', p.username,
      'display_name', p.display_name,
      'avatar_url', p.avatar_url,
      'bio', p.bio
    ) order by p.username), '[]'::jsonb)
    into found_players
    from (
      select * from public.profiles p
      where p.deleted_at is null
        and p.deletion_status = 'active'
        and (viewer is null or viewer = p.id or not public.users_are_blocked(viewer, p.id))
        and (p.username ilike '%' || needle || '%' or p.display_name ilike '%' || needle || '%')
      order by p.username
      limit 6
    ) p;
  end if;

  return jsonb_build_object('clips', found_clips, 'players', found_players);
end;
$$;

create or replace function public.search_explore(
  query text default null,
  hero text default null,
  kind text default 'clips',
  page_limit integer default 12
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  needle text := nullif(left(btrim(coalesce(query, '')), 80), '');
  hero_id text := nullif(lower(btrim(coalesce(hero, ''))), '');
  lim integer := least(greatest(coalesce(page_limit, 12), 1), 24);
begin
  if kind not in ('clips', 'players', 'heroes') then
    raise exception 'invalid search' using errcode = '22023';
  end if;
  if hero_id is not null and hero_id !~ '^[a-z0-9 -]{1,40}$' then
    raise exception 'invalid search' using errcode = '22023';
  end if;
  if needle is not null then
    needle := replace(replace(needle, '%', ''), '_', '');
  end if;

  if kind = 'players' then
    return coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id,
        'username', p.username,
        'display_name', p.display_name,
        'avatar_url', p.avatar_url,
        'bio', p.bio
      ) order by p.username)
      from (
        select * from public.profiles p
        where p.deleted_at is null
          and p.deletion_status = 'active'
          and (viewer is null or viewer = p.id or not public.users_are_blocked(viewer, p.id))
          and (
            needle is null
            or p.username ilike '%' || needle || '%'
            or p.display_name ilike '%' || needle || '%'
          )
        order by p.username
        limit lim
      ) p
    ), '[]'::jsonb);
  end if;

  if kind = 'heroes' then
    return coalesce((
      select jsonb_agg(jsonb_build_object('hero_id', h.label, 'clip_count', h.clip_count) order by h.clip_count desc, lower(h.label))
      from (
        select mode() within group (order by tag) as label, count(*) as clip_count
        from public.clips c
        join public.profile_settings s on s.profile_id = c.user_id
        cross join lateral unnest(c.hero_tags) as tag
        where c.status = 'published'
          and c.visibility = 'public'
          and (case when c.kind = 'photo' then s.show_posts else s.show_highlights end)
          and (hero_id is null or lower(tag) = hero_id)
          and (needle is null or tag ilike '%' || needle || '%')
          and (viewer is null or not public.users_are_blocked(viewer, c.user_id))
        group by lower(tag)
        order by count(*) desc, lower(tag)
        limit lim
      ) h
    ), '[]'::jsonb);
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id,
      'title', c.title,
      'hero_tags', c.hero_tags,
      'views_count', c.views_count,
      'likes_count', c.likes_count,
      'created_at', c.created_at,
      'username', p.username,
      'display_name', p.display_name,
      'avatar_url', p.avatar_url
    ) order by c.created_at desc)
    from (
      select c.*
      from public.clips c
      join public.profiles p on p.id = c.user_id
      join public.profile_settings s on s.profile_id = p.id
      where c.status = 'published'
        and c.visibility = 'public'
        and p.deleted_at is null
        and p.deletion_status = 'active'
        and (case when c.kind = 'photo' then s.show_posts else s.show_highlights end)
        and (hero_id is null or hero_id = any(c.hero_tag_keys))
        and (
          needle is null
          or c.title ilike '%' || needle || '%'
          or p.username ilike '%' || needle || '%'
        )
        and (viewer is null or not public.users_are_blocked(viewer, c.user_id))
      order by c.created_at desc
      limit lim
    ) c
    join public.profiles p on p.id = c.user_id
  ), '[]'::jsonb);
end;
$$;

create or replace function public.edit_clip(target uuid, new_title text, new_description text, new_tags text[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer uuid := public.requesting_profile_id();
  clip public.clips;
  clean_title text := btrim(coalesce(new_title, ''));
  clean_description text := btrim(coalesce(new_description, ''));
  clean_tags text[] := coalesce(new_tags, '{}');
  tag text;
  changed boolean;
begin
  if viewer is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  -- Hard bounds first (what the table itself allows); the 90 / 500 limits are checked against the saved post below.
  if char_length(clean_title) > 120 or char_length(clean_description) > 2000 then
    raise exception 'invalid clip' using errcode = '22023';
  end if;
  if coalesce(array_length(clean_tags, 1), 0) > 5 then
    raise exception 'invalid clip' using errcode = '22023';
  end if;
  -- A tag is kept exactly as written: letters, numbers, spaces and hyphens (any capitalisation), and no two tags may
  -- differ only by capital letters.
  foreach tag in array clean_tags loop
    if tag !~ '^[A-Za-z0-9]([A-Za-z0-9 -]{0,38}[A-Za-z0-9])?$' or tag ~ '  ' then
      raise exception 'invalid clip' using errcode = '22023';
    end if;
  end loop;
  if (select count(distinct lower(t)) from unnest(clean_tags) as x(t)) <> coalesce(array_length(clean_tags, 1), 0) then
    raise exception 'invalid clip' using errcode = '22023';
  end if;

  select * into clip from public.clips where id = target and user_id = viewer for update;
  if not found or clip.status <> 'published' then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  -- Title up to 90 and description up to 500, each on its own. A post saved under the earlier limits may keep a longer
  -- field exactly as it is; an edit cannot make a field longer than that, or replace it with another over-long text.
  if (char_length(clean_title) > 90 and clean_title is distinct from clip.title)
     or (char_length(clean_description) > 500 and clean_description is distinct from clip.description) then
    raise exception 'invalid clip' using errcode = '22023';
  end if;

  if clip.kind = 'photo' then
    -- A photo post's text can be edited at any time (the title may be empty). Only the text and tags change here: the
    -- images, their order, the visibility, the owner and the publication date are never touched by this function.
    null;
  else
    if clean_title = '' then
      raise exception 'invalid clip' using errcode = '22023';
    end if;
    if now() > coalesce(clip.published_at, clip.created_at) + interval '15 minutes' then
      raise exception 'edit window closed' using errcode = '42501';
    end if;
  end if;

  changed := clip.title is distinct from clean_title
    or clip.description is distinct from clean_description
    or clip.hero_tags is distinct from clean_tags;

  if changed then
    update public.clips
    set title = clean_title,
        description = clean_description,
        hero_tags = clean_tags,
        edited_at = now()
    where id = target
    returning * into clip;

    -- Someone added to the description by this edit is told; anyone already told about this post is not told again.
    perform public.record_mentions('clip', target);
  end if;

  return jsonb_build_object(
    'id', clip.id,
    'title', clip.title,
    'description', clip.description,
    'hero_tags', clip.hero_tags,
    'edited_at', clip.edited_at,
    'editable_until', case when clip.kind = 'photo' then null else coalesce(clip.published_at, clip.created_at) + interval '15 minutes' end
  );
end;
$$;
