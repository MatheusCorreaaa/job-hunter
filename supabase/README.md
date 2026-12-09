# Ponte Muse no Job Hunter

O Muse envia vagas para uma Edge Function do Supabase. O Job Hunter lê `muse_jobs` durante a sincronização da conta, com o radar real ativo. As preferências do perfil determinam quais vagas aparecem, e o app calcula a aderência localmente. As vagas entram na sincronização de histórico quando são salvas ou têm candidatura registrada.

O Muse deve conferir o anúncio original antes do envio. Para vagas remotas, informe em `location` a região de onde o candidato pode trabalhar, como `Brasil`, `Portugal` ou `América Latina`. Em vagas presenciais e híbridas, informe a cidade e o estado ou país. Veja o [exemplo de envio](examples/muse-jobs.json).

## Configuração no Supabase

1. Vincule o projeto com `supabase link --project-ref <ref-do-projeto>` e aplique a migration com `supabase db push`.
2. Copie o UUID da conta que vai receber vagas em **Authentication → Users**. Configure `MUSE_INGEST_USER_ID` com esse UUID e `MUSE_INGEST_SECRET` com um segredo gerado por `openssl rand -hex 32`. Use **Edge Functions → Secrets** no painel ou `supabase secrets set --env-file <arquivo-local-protegido>`.
3. Publique com `supabase functions deploy muse-jobs-ingest`. O `config.toml` desabilita a exigência de JWT para esta função. O servidor autentica cada requisição com o segredo e valida a conta de destino antes de consultar a tabela.
4. Configure no Muse a URL da função, o UUID da conta autorizada e o segredo por um canal seguro.

O segredo e a chave de serviço ficam fora do repositório. O aplicativo lê a tabela com a sessão normal da conta, e o RLS permite que cada usuário veja somente as próprias vagas.

### Configuração pelo banco

A função também aceita uma configuração provisionada no esquema privado `job_hunter_private`. A tabela `muse_ingest_credentials` guarda uma única conta destinatária e o SHA-256 do texto hexadecimal de `MUSE_INGEST_SECRET`. A leitura é restrita ao papel de serviço. O Muse usa o segredo original no cabeçalho `x-muse-secret`. Se os dois secrets estiverem configurados no painel, eles têm prioridade sobre a configuração do banco.

## Contrato e teste

A função atende em `https://<ref-do-projeto>.supabase.co/functions/v1/muse-jobs-ingest`. Configure `MUSE_URL`, `MUSE_USER_ID` e `MUSE_INGEST_SECRET` na sua sessão local e rode os exemplos na raiz do repositório. O teste de envio registrará uma vaga na conta indicada. Use uma conta de teste e um anúncio real que você verificou.

```bash
jq --arg id "$MUSE_USER_ID" --arg published "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  '.user_id = $id | .jobs[0].published_at = $published' supabase/examples/muse-jobs.json |
curl -fsS "$MUSE_URL" \
  -H "x-muse-secret: $MUSE_INGEST_SECRET" \
  -H 'Content-Type: application/json' \
  --data-binary @-
```

Troque as URLs fictícias do exemplo e use a data real do anúncio ao enviar vagas. O POST aceita lotes de até 50 e responde com `inserted`, `updated`, `skipped` e `errors`. A primeira gravação conta como inserção, e repetir a mesma URL canônica conta como atualização.

```bash
curl -fsS -G "$MUSE_URL" \
  -H "x-muse-secret: $MUSE_INGEST_SECRET" \
  --data-urlencode "user_id=$MUSE_USER_ID"
```

O GET lista `source_urls` publicadas nos últimos 30 dias. Quando `next_offset` vier preenchido, passe esse valor em `offset` para buscar a página seguinte. O Muse pode usar as URLs para enviar só as novas vagas. O banco também deduplica por conta e URL.

Rode `npm run check` e `node --test` para validar o código do aplicativo e o contrato HTTP da ponte.


## Busca automática no Jooble

A Edge Function `jooble-search` aceita apenas sessões autenticadas do Job Hunter. O aplicativo envia palavras-chave e localidades e valida os links de vagas retornados antes de exibi-los no radar.

1. Solicite uma chave para o mercado brasileiro no [portal da API do Jooble](https://br.jooble.org/api/about).
2. Aplique as migrations do projeto e publique `jooble-search` com a [Supabase CLI](https://supabase.com/docs/guides/functions/deploy). A função verifica a sessão no Supabase Auth e usa a configuração JWT registrada em `supabase/config.toml`.
3. Crie o segredo `JOOBLE_API_KEY` em **Edge Functions → Secrets** no painel do Supabase. Use a chave do Jooble Brasil. O executável do Job Hunter usa apenas a chave pública do Supabase.
4. Entre no Job Hunter, confirme que o Jooble está marcado em **Fontes e contas** e clique em **Buscar agora**.

O servidor limita cada rodada a quatro consultas, com até 24 consultas por conta e 100 no total por dia UTC para respeitar a [cota gratuita do Jooble](https://help.jooble.org/en/support/solutions/articles/60001448238). O radar alterna as localidades quando há mais de quatro preferências. As outras fontes continuam consultando vagas no exterior de acordo com as preferências. Para usar o Jooble em outro mercado, o provedor exige uma chave daquele país.
