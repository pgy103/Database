-- 답변 생성에 실패한 질문은 사용량에서 되돌림
create or replace function public.refund_chat_quota(p_client text)
returns void
language sql
security invoker
set search_path = ''
as $$
  update public.chat_usage
  set count = count - 1
  where client_hash = p_client
    and day = (now() at time zone 'Asia/Seoul')::date
    and count > 0;
$$;
revoke execute on function public.refund_chat_quota(text) from public, anon, authenticated;
grant execute on function public.refund_chat_quota(text) to service_role;
