-- 질문 임베딩과 가장 비슷한 규정을 찾는 함수 (챗봇 Edge Function 전용)
create or replace function public.match_data(
  query_embedding extensions.vector(768),
  match_count int default 4
)
returns table (id bigint, category text, title text, content text, similarity float)
language sql
stable
security invoker
set search_path = ''
as $$
  select d.id, c.title, d.title, d.content,
         1 - (d.embedding operator(extensions.<=>) query_embedding) as similarity
  from public.data d
  join public.category c on c.id = d.category_id
  where d.embedding is not null
  order by d.embedding operator(extensions.<=>) query_embedding
  limit least(match_count, 10);
$$;

-- 브라우저(anon/authenticated)에서 직접 호출하지 못하게 하고, 서버(service_role)만 사용
revoke execute on function public.match_data(extensions.vector, int) from public, anon, authenticated;
grant execute on function public.match_data(extensions.vector, int) to service_role;
