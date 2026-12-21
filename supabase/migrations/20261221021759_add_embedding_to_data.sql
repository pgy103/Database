-- content 임베딩(Gemini gemini-embedding-2, 768차원) 저장용 컬럼
create extension if not exists vector with schema extensions;

alter table public.data add column embedding extensions.vector(768);

create index data_embedding_idx on public.data
  using hnsw (embedding extensions.vector_cosine_ops);

-- 제목이나 내용이 바뀌면 기존 임베딩을 비워서 다시 임베딩되게 함
create or replace function public.reset_data_embedding()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.title is distinct from old.title or new.content is distinct from old.content then
    new.embedding := null;
  end if;
  return new;
end;
$$;

create trigger data_reset_embedding
  before update on public.data
  for each row execute function public.reset_data_embedding();
