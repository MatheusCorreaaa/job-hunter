# Job Hunter

Aplicativo desktop para descobrir vagas de diferentes áreas e acompanhar candidaturas em um só lugar. O radar combina buscas em portais de emprego com pesquisa na web, verifica os anúncios na origem e usa as preferências do seu perfil para ordenar os resultados.

[Baixar o Job Hunter](https://job-hunter-desktop-download.breezyfudge3.chatgpt.site) · [Primeiros passos](#primeiros-passos) · [Executar pelo código-fonte](#executar-pelo-código-fonte) · [Histórico de mudanças](CHANGELOG.md)

![Radar do Job Hunter em modo escuro, com a lista de vagas à esquerda e a aderência e os requisitos da vaga selecionada à direita](docs/imagens/radar.png)

*As capturas mostram o modo de demonstração com vagas fictícias.*

## Instalação

| Plataforma | Como abrir |
| --- | --- |
| **Windows x64** | Baixe o instalador da versão mais recente. Quem usa o ZIP portátil faz essa migração uma vez para receber as próximas versões pelo aplicativo. [Versões para Windows](https://github.com/MatheusCorreaaa/job-hunter/releases/latest) |
| **macOS e Linux** | Baixe o ZIP portátil da versão 0.5.0, extraia e rode `bash "Abrir Job Hunter.sh"` na pasta extraída. A primeira execução baixa o Electron. |

Consulte o [guia do pacote](release/LEIA-ME.md) para ver os requisitos de cada plataforma e como trocar de versão.

## Primeiros passos

### 1. Configure seu perfil e suas preferências

Abra **Meu perfil** para registrar seu curso, experiência e competências. Você também pode selecionar o PDF do seu currículo para localizá-lo durante uma candidatura.

Em **Preferências do radar**, combine áreas, cargos e níveis de interesse, de estágio a sênior. Escolha as modalidades e informe uma cidade ou país por linha. Indique separadamente de onde você pode trabalhar em vagas remotas. O curso pode entrar nos termos de busca, e as competências ajudam a ordenar as vagas por aderência.

![Preferências do radar com campos para áreas, cargos, níveis, modalidades e localidades, incluindo a região de trabalho remoto](docs/imagens/preferencias.png)

### 2. Busque e compare vagas

No **Radar de vagas**, clique em **Ativar busca real**. Depois de ativar, use **Buscar agora** para rodar uma nova consulta. A lista aceita filtros e busca por cargo, empresa ou tecnologia. Abra um cartão para ver os requisitos, os diferenciais, a página de origem e o motivo da pontuação de aderência.

Use o **marcador** para guardar uma vaga em **Vagas salvas**. Use a **lixeira** para removê-la do radar e evitar que volte em outra busca. Com **Importar link**, você pode verificar o endereço de um anúncio encontrado no Google ou diretamente no portal.

### 3. Acompanhe suas candidaturas

**Abrir candidatura** carrega o formulário do portal dentro do Job Hunter e registra a vaga como **Em preenchimento**. Faça o envio pelo formulário e depois clique em **Marcar como enviada**. Em **Candidaturas**, você pode atualizar a etapa, registrar respostas e fazer anotações.

Se já enviou o currículo por fora, use **Candidaturas → Registro manual** para cadastrar empresa, cargo, link, portal, modalidade e localidade. O registro aparece no mesmo painel de acompanhamento.

![Tela de candidaturas com a lista de vagas à esquerda e a etapa e as notas da candidatura selecionada à direita](docs/imagens/candidaturas.png)

## Como a busca funciona

- **Fontes.** Em cada rodada, o radar consulta os portais selecionados e pesquisa palavras-chave pelo Firecrawl em paralelo, respeitando os limites de cada serviço. Você pode ajustar essas fontes em **Fontes e contas**.
- **Jooble.** A API oficial pesquisa vagas no Brasil para quem está conectado ao Job Hunter. As palavras-chave usam os cargos, níveis e modalidades escolhidos. A chave é configurada pelo administrador no servidor. [Configuração do Jooble](supabase/README.md#busca-automática-no-jooble)
- **Google.** Use **Abrir pesquisa no Google** em **Fontes e contas** para pesquisar manualmente com as palavras-chave do perfil. Para salvar uma vaga encontrada, use **Importar link** no radar.
- **Verificação.** Para entrar no radar, a vaga deve ter sido publicada nos últimos 30 dias e ter uma página original e um caminho de candidatura verificáveis.
- **Horários.** O app consulta as fontes às **08h, 16h e 22h**, no horário de Brasília, enquanto estiver em execução. Em **Configurações**, você pode conferir a próxima rodada. O radar notifica novas correspondências e sinaliza falhas persistentes na busca.
- **Portais.** Em **Fontes e contas**, confira quantos anúncios foram avaliados, tiveram a situação confirmada e combinaram com o perfil. Quando um portal recusa ou limita a consulta automática, o radar mantém as outras fontes em busca. Catho e 99jobs ficam em **Portais de candidatura** para acesso manual.

![Tela de fontes e contas com o Firecrawl e a seleção dos portais consultados pelo radar](docs/imagens/fontes.png)

Ao entrar em uma conta Job Hunter, o perfil, as preferências do radar, as vagas salvas e as candidaturas são sincronizados pelo Supabase. O PDF do currículo e as sessões dos portais ficam no computador. As consultas do radar usam fontes públicas. O envio de cada candidatura é feito por você no formulário do portal.

Quando a ponte Muse está configurada para a sua conta, **Buscar agora** consulta também as vagas já recebidas. Elas passam pelos mesmos filtros do radar assim que a leitura termina. [Configuração e contrato da ponte Muse](supabase/README.md)

## Conta e atualizações

Nas versões configuradas com Supabase, use um código recebido por e-mail ou **Continuar com Google** na tela de entrada. Em **Meu perfil**, confira o estado da sincronização, importe o histórico da versão anterior quando disponível ou saia da conta.

Na aba **Atualizações**, veja o que mudou em cada versão. A versão instalada pelo novo instalador do Windows x64 baixa as versões publicadas no GitHub em segundo plano e instala ao sair do Job Hunter. Quem usa o ZIP portátil precisa trocar para o instalador uma vez.

## Executar pelo código-fonte

O projeto usa **Electron**, **JavaScript**, **HTML** e **CSS**. A busca roda em um processo separado e usa **Undici** para as requisições e **Cheerio** para ler as páginas.

Com Node.js 22 ou mais recente, rode os comandos abaixo.

```sh
git clone https://github.com/MatheusCorreaaa/job-hunter.git
cd job-hunter
npm ci
npm start
```

Para verificar a sintaxe e rodar os testes automatizados do radar, execute estes comandos.

```sh
npm run check
node --test
```

Ao empacotar para Windows, use `npm run brand:windows -- electron.exe "Job Hunter.exe"` na cópia extraída da distribuição oficial do Electron para aplicar o ícone do aplicativo.

A execução pelo código-fonte funciona com os dados locais. Para habilitar contas e gerar o novo instalador, siga o [guia do Supabase e de publicação para Windows](docs/contas-e-atualizacoes.md).

## Atualizações

Use uma branch por atualização e descreva no pull request o que mudou, por que mudou e como foi testado. Registre o que afeta quem usa o app no [histórico de mudanças](CHANGELOG.md) e publique as notas nas [versões do GitHub](https://github.com/MatheusCorreaaa/job-hunter/releases) após a integração à `main`.
