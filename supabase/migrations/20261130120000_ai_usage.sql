-- How much AI each interview used (owner request, 2026-11-30). The first step toward the "AI credits" limit that Pathway will have:
-- before choosing the limits we need the REAL cost of an interview. Gemini reports the tokens of every call; the `session` and
-- `interviews-api` functions now add them up here, per model, because the price depends on the model and on whether the input was audio.
--
-- Shape of `ai_usage`: { "<model>": { "in_text": n, "in_audio": n, "out": n, "calls": n } }, summed over the whole life of the interview
-- (every answer, the evaluation and any redone evaluation). Only numbers: no text, no audio, nothing the candidate said. It is erased
-- with the interview (the one-year purge deletes the whole row).
--
-- The table keeps its privileges (service_role only). The new function can only be run by the edge functions (service_role).
-- Safe to run on a project that already has interviews: the column has a default. Old interviews simply show an empty `{}`.
--
-- To undo:
--   drop function public.witcher_add_usage(uuid, text, bigint, bigint, bigint, integer);
--   alter table public.interviews drop column ai_usage;

alter table public.interviews add column if not exists ai_usage jsonb not null default '{}'::jsonb;

create or replace function public.witcher_add_usage(
  p_id uuid, p_model text, p_input_text bigint, p_input_audio bigint, p_output bigint, p_calls integer
)
returns void
language plpgsql
security invoker
set search_path to ''
as $function$
begin
  if p_model is null or char_length(p_model) < 1 or char_length(p_model) > 80 then
    return;
  end if;
  update public.interviews
     set ai_usage = jsonb_set(
           ai_usage,
           array[p_model],
           jsonb_build_object(
             'in_text',  coalesce((ai_usage -> p_model ->> 'in_text')::bigint, 0)  + greatest(p_input_text, 0),
             'in_audio', coalesce((ai_usage -> p_model ->> 'in_audio')::bigint, 0) + greatest(p_input_audio, 0),
             'out',      coalesce((ai_usage -> p_model ->> 'out')::bigint, 0)      + greatest(p_output, 0),
             'calls',    coalesce((ai_usage -> p_model ->> 'calls')::bigint, 0)    + greatest(p_calls, 0)
           ),
           true)
   where id = p_id;
end;
$function$;

revoke all on function public.witcher_add_usage(uuid, text, bigint, bigint, bigint, integer) from public, anon, authenticated;
grant execute on function public.witcher_add_usage(uuid, text, bigint, bigint, bigint, integer) to service_role;
