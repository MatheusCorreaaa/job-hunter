# Contas e atualizações do Job Hunter

## Preparar o Supabase

1. Confira a [migração da tabela de sincronização](../supabase/migrations/20261203001007_job_hunter_state.sql) no histórico do Supabase. Ela já foi aplicada no projeto do Job Hunter. Para configurar um projeto novo, execute o SQL da migração. A tabela usa políticas por usuário para que cada conta acesse apenas os próprios dados.
2. Em **Authentication → Sign In / Providers**, habilite o cadastro por e-mail. Configure o SMTP em **Authentication → Emails → SMTP Settings** para entregar mensagens a usuários externos.
3. No Google Cloud, cadastre um cliente OAuth do tipo **Aplicativo da Web** com a URL de callback do Supabase. A tela do provedor Google no Supabase mostra o endereço exato. Em **Authentication → Sign In / Providers → Google**, informe o ID e o segredo do cliente e ative o provedor. Configure o público da tela de consentimento para as contas que poderão entrar.
4. Em **Authentication → URL Configuration → Redirect URLs**, adicione `http://127.0.0.1:*/job-hunter/auth/callback/*`. O Job Hunter abre o Google no navegador padrão e recebe a autorização em uma porta temporária deste computador.

### Modelos de código por e-mail

Em **Authentication → Emails → Templates**, use `{{ .Token }}` no corpo dos dois modelos e oriente a pessoa a digitar o código no Job Hunter.

- **Confirm sign up** para o primeiro cadastro ou para endereços ainda sem confirmação.
- **Magic link or OTP** para quem já confirmou o e-mail.

Ao usar `onboarding@resend.dev`, o Resend só entrega ao endereço da conta Resend. Para atender usuários externos, verifique um domínio no provedor SMTP e configure um remetente desse domínio.

Consulte as orientações oficiais sobre [códigos por e-mail](https://supabase.com/docs/guides/auth/auth-email-passwordless), [SMTP](https://supabase.com/docs/guides/auth/auth-smtp), [login com Google](https://supabase.com/docs/guides/auth/social-login/auth-google) e [URLs de redirecionamento](https://supabase.com/docs/guides/auth/redirect-urls).

## Configurar e validar

Defina `JOB_HUNTER_SUPABASE_URL` e `JOB_HUNTER_SUPABASE_KEY` no terminal que executa `npm start`. Use a URL do projeto e a chave pública `sb_publishable_…`. O segredo OAuth fica no Supabase.

Teste os dois modos de login com uma conta de teste. Salve uma preferência e uma candidatura, entre com a mesma conta em outro dispositivo e confirme se as alterações chegaram. A sincronização conserva preferências, vagas salvas e candidaturas. O PDF do currículo e as sessões de portais ficam no dispositivo.

Quem migra do ZIP anterior pode usar **Meu perfil → Importar dados deste computador** depois de entrar. Isso copia os registros para a conta selecionada.

## Publicar no Windows

1. No GitHub, abra **Settings → Secrets and variables → Actions → Variables** e adicione `JOB_HUNTER_SUPABASE_URL` e `JOB_HUNTER_SUPABASE_KEY`.
2. Atualize a versão em `package.json` e `package-lock.json` e descreva as mudanças no topo do [CHANGELOG](../CHANGELOG.md). Abra o PR e integre a versão à `main`.
3. Crie uma tag com a mesma versão, como `v0.6.0`, e envie a tag para o GitHub. O [workflow do instalador](../.github/workflows/windows-release.yml) roda os testes, gera o NSIS x64, valida o manifesto de atualização e publica os arquivos no GitHub Releases.
4. Na primeira migração, instale o novo **Job Hunter Setup**. A partir daí, o app baixa as versões publicadas e oferece **Reiniciar e atualizar**. O download concluído também é aplicado ao sair do aplicativo.

Para gerar um instalador local, configure as mesmas variáveis no terminal e execute `npm run dist:windows`. O **Job Hunter para Windows** também pode ser executado manualmente no GitHub Actions para gerar um instalador de teste.
