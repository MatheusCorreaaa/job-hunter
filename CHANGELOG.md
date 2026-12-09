# Histórico de mudanças

## 0.6.5 · 9 de dezembro de 2026

- Integrei a API oficial do Jooble à busca automática de vagas no Brasil. As consultas usam as palavras-chave e localidades do radar, com ativação centralizada no Supabase.
- Mantive a pesquisa por palavras-chave do Google acessível pelo botão **Abrir pesquisa no Google**.
- Mostrei quando a integração com o Jooble aguarda ativação ou atinge o limite diário. Os outros portais continuam sendo consultados.

## 0.6.4 · 8 de dezembro de 2026

- Liguei a consulta ao Muse ao botão **Buscar agora**. As vagas recebidas aparecem assim que a leitura do Supabase termina, em paralelo à busca nos portais.
- Apliquei o ícone do Muse em **Fontes e contas** e nos cartões e detalhes das vagas.
- Usei o navegador interno quando o Google exige JavaScript e adicionei um botão para abrir a pesquisa quando a consulta automática fica indisponível.

## 0.6.3 · 8 de dezembro de 2026

- Integrei ao radar as vagas recebidas pelo Muse durante a sincronização da conta do Job Hunter.
- Apliquei os filtros de localidade, modalidade, nível e data do radar às vagas do Muse. O aplicativo calcula a aderência pelo perfil e reúne anúncios repetidos em uma única vaga.
- Adicionei o status do Muse em **Fontes e contas** e a identificação da origem nos detalhes da vaga.

## 0.6.2 · 8 de dezembro de 2026

- Adicionei a busca automática por palavras-chave no Google às rodadas manuais e agendadas, em paralelo às consultas aos portais e ao Firecrawl.
- Mostrei na tela **Fontes e contas** o resultado da consulta ao Google e quantos anúncios encontrados por ele chegaram ao radar após checagem na origem.
- Mantive as outras fontes em execução quando o Google pede verificação de acesso ou limita a consulta.

## 0.6.1 · 8 de dezembro de 2026

- Ampliei a busca por termos relacionados à área, ao curso e aos cargos escolhidos. Corrigi a interpretação de ADS para evitar confusão com vagas de publicidade.
- Corrigi a busca pública do Super Estágios por cidade e curso. Separei a busca por localidade da busca remota para descobrir mais anúncios na web.
- Reduzi o tempo máximo da busca e a repetição de consultas quando uma fonte sinaliza limite de acesso.
- Mostrei em **Fontes e contas** quantos anúncios tiveram a situação confirmada, quantos passaram pelos filtros e por que uma fonte ficou parcial.
- Corrigi a identificação de vagas encerradas e a importação de links diretos de plataformas de recrutamento.

## 0.6.0

- Adicionou login por código de e-mail e pelo Google.
- Sincroniza perfil, preferências do radar, vagas salvas e histórico de candidaturas por conta.
- Adicionou a aba **Atualizações**, com notas por versão e download automático no instalador do Windows x64.
- Adicionou importação opcional do histórico de quem já usava o aplicativo neste computador.

## 0.5.0 · 25 de novembro de 2026

- Personalizou o radar por áreas, cargos, níveis, modalidades e várias localidades.
- Usou o curso e as competências do perfil para encontrar e ordenar vagas de diferentes áreas.
- Acrescentou busca web por palavras-chave e importação de links com verificação do anúncio no portal de origem.
- Incluiu lixeira nos cartões para remover vagas do radar e impedir seu retorno nas próximas buscas.

## 0.4.11 · 24 de novembro de 2026

- Restaurou a ilustração original do banner **Seu radar de vagas** e o ícone de radar no menu lateral.

## 0.4.10 · 24 de novembro de 2026

- Aplicou a marca roxa de binóculos no menu, no painel do radar e na página de download.
- Atualizou o ícone da janela, da barra de tarefas, da bandeja, das notificações e do executável Windows.

## 0.4.9 · 24 de novembro de 2026

- A etapa de uma candidatura registrada manualmente aparece ao lado do nome da empresa em **Candidaturas → Vagas do radar**, como nas demais candidaturas.

## 0.4.8 · 24 de novembro de 2026

- A busca roda em um processo separado, que é encerrado ao final da rodada. O navegador de candidaturas é inicializado quando necessário.
- A lista começa com 30 vagas. O botão **Mostrar mais vagas** carrega o próximo grupo, e os filtros continuam pesquisando todos os resultados.
- O radar agrupa as atualizações da lista e reduz o trabalho de comparação de vagas repetidas.
- O ZIP do Windows usa compressão mais alta.
- Catho e 99jobs passaram para **Portais de candidatura**. A Catho recusou a consulta pública automática e as vagas recentes compatíveis da 99jobs não puderam ser verificadas nos testes. A busca automática continua com 12 portais.

## 0.4.7 · 24 de novembro de 2026

- Atualizou as rotas de pesquisa do Glassdoor, Empregos.com.br e 99jobs.
- Mostrou os motivos de consultas parciais ou indisponíveis em **Fontes e contas** e interrompeu novas consultas diretas ao mesmo endereço quando o portal sinaliza limite de requisições. [Alterações no GitHub](https://github.com/MatheusCorreaaa/job-hunter/commit/a2fa03585cdd9a320320c43a6e99503383784db9)

## 0.4.6 · 24 de novembro de 2026

- Adicionou cadastro manual de candidaturas com empresa, cargo, logo, portal, modalidade, localidade, datas, requisitos, etapa e notas.
- Mostrou registros manuais em **Candidaturas → Vagas do radar**, com opção de editar e reabrir a candidatura. [Alterações no GitHub](https://github.com/MatheusCorreaaa/job-hunter/commit/3e5d3336a18f90d0241deddbd8dc3aac04e33a92)

## 0.4.3

- Usou o mesmo ícone de radar na interface e na barra de tarefas. [Alterações no GitHub](https://github.com/MatheusCorreaaa/job-hunter/commit/a0a61408bd3a81363b0bcd69a2f1414db799ae6e)

## 0.4.2

- Aplicou o ícone do Job Hunter no Windows.

## 0.4.1

- Melhorou a atualização do aplicativo, a apresentação das fontes e o controle dos horários da busca.

## 0.4.0

- Primeira versão do aplicativo no repositório, com radar de vagas, navegador integrado, acompanhamento de candidaturas e configuração das fontes.
