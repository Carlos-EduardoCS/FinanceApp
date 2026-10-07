# Verificação da primeira versão

Verificação inicial em 5 de outubro de 2026, usando Node.js 24.21 e Google Chrome, com dados criados exclusivamente para teste. Resultados atualizados em 6 de outubro de 2026.

## Resultado

- A última suíte completa passou com 63 testes automáticos. O detalhamento da preparação Neon/Vercel está na atualização ao final deste documento.
- As 12 verificações iniciais completas no navegador passaram.
- As 2 verificações iniciais adicionais com falha de conexão simulada passaram.
- Nenhum erro de JavaScript ou de política de conteúdo nos fluxos normais verificados.

## Fluxos conferidos

Entrada somente com nome; perfil novo sem valores de exemplo; saudação correta de manhã, tarde e noite; cadastro, edição e exclusão de receitas e despesas; cálculo em centavos; confirmação de pendências; categorias personalizadas; proteção de categorias em uso; contas recorrentes sem duplicações; exclusão de uma ocorrência; pausa e retomada sem recriar meses pausados; atualização do nome e aparência; sincronização entre dois navegadores independentes pelo mesmo link; conflito de gravação sem sobrescrever a alteração anterior; exportação CSV; backup sem chave de acesso; importação em novo perfil; separação entre perfis com o mesmo nome; limpeza de filtros ao trocar perfil.

A navegação nas cinco telas foi conferida em uma janela de 390 × 844 pixels, incluindo foco por teclado no menu e formulários. A tela inicial também foi conferida em 1366 × 900 pixels.

As falhas simuladas confirmaram que um link pessoal continua utilizável após uma interrupção de conexão e que repetir uma importação mantém o perfil atual até a conclusão, reutilizando o perfil criado na primeira tentativa.

Os testes do servidor confirmaram a persistência após reiniciar, a separação por chave de acesso e a recusa de alterações inválidas ou de versões antigas.

## Limite desta entrega

A verificação entre aparelhos foi feita com duas sessões independentes conectadas ao servidor local. O código de sincronização está implementado; não houve publicação em um serviço na internet nem contratação de hospedagem. As instruções de rede local e de armazenamento persistente estão em README.md.

## Atualização de 6 de outubro de 2026: salário, entradas e despesas

Os 35 testes automáticos passaram novamente. Foram realizadas mais 9 verificações no navegador, em um servidor de teste separado dos dados de uso, todas aprovadas:

- O atalho de salário abre uma entrada recebida, com descrição e categoria de salário selecionadas.
- Outra entrada soma ao salário; cancelar o formulário não cria uma categoria.
- Salário de R$ 3.000,00 + entrada de R$ 500,00 − despesa de R$ 1.200,00 produz saldo de R$ 2.300,00.
- Os três atalhos cabem no celular e têm áreas de interação adequadas.
- Lançamentos e categoria de outras entradas são persistidos pelo servidor.
- Uma despesa pendente só reduz o saldo quando seu pagamento é confirmado.
- Editar o salário ou uma despesa e excluir um gasto recalcula os totais.
- Centavos e saldo continuam corretos após reabrir o perfil; a categoria de outras entradas é reutilizada.
- O novo fluxo não apresenta erros de JavaScript ou de política de conteúdo.

## Entrada em três etapas, em 6 de outubro de 2026

O fluxo inicial agora é **Boas-vindas → Nome e salário → Resumo**. Nome e salário inicial são validados e gravados juntos na primeira revisão do perfil, antes de apresentar o resumo.

Passaram 40 testes automáticos, incluindo cinco novos testes para criação com salário, salário zero, recusa de dados inválidos sem criar perfil e retorno pelo link sem reenviar o salário.

As 11 verificações do fluxo no navegador passaram: primeira tela sem campos; segunda tela com nome e salário; botão Voltar preservando o formulário sem salvar; salário inválido impedindo envio; abertura diretamente no resumo; uma única entrada de salário persistida; recálculo com outras entradas e despesas; retorno no mesmo navegador e por link em outro navegador sem duplicação; salário zero sem lançamento; retentativa após falha de conexão; três etapas no celular; ausência de erros de JavaScript e política de conteúdo. Alguns desses cenários foram agrupados na mesma verificação.

## Animações e navegação, em 6 de outubro de 2026

As transições suaves foram acrescentadas entre boas-vindas e informações e entre as cinco abas. Depois de confirmar o formulário, o perfil é salvo antes de apresentar **Que bom tê-lo conosco**: uma letra a cada 65 ms, seguida de uma pausa de 850 ms após completar a frase. O botão **Ir para o resumo** e as teclas **Escape, Enter e Espaço** permitem pular essa apresentação.

A suíte completa passou com **54 testes automáticos**, incluindo **14 testes de animação**. A preferência por movimento reduzido foi verificada nos testes automáticos: não há deslocamento nem escrita letra a letra, e a frase inteira aparece brevemente. Esse comportamento não foi testado no navegador nesta atualização.

As verificações no navegador via CUA usaram o servidor de teste em `127.0.0.1:4174`, separado dos dados de uso, com telas de **1280 × 720** e **390 × 844** pixels:

- Uma nova criação com salário de R$ 3.000,00 apresentou o valor correto; retornar ao perfil manteve uma única entrada de salário.
- A escrita progressiva foi observada em 17 quadros, de “Q” até a frase completa. Ao terminar, o resumo abriu automaticamente.
- As cinco abas abriram com transição e não reapresentaram a frase. Em três mudanças rápidas, a última escolha determinou a tela **Meu perfil**.
- Abrir o menu móvel durante a troca de aba preservou o foco em **Categorias** e manteve o conteúdo principal bloqueado para interação (`main.inert = true`).
- O botão **Ir para o resumo** funcionou no celular; o resumo abriu com o atributo `inert` removido e o conteúdo novamente disponível para interação.
- Não foram registrados erros de console nos fluxos verificados.

## Substituição da apresentação pelo loader, em 6 de outubro de 2026

A apresentação com frase foi substituída pelo loader fornecido: três bolinhas com suas respectivas sombras, em dourado champagne sobre o fundo grafite. A animação mantém o salto, a deformação e os atrasos individuais de 0,2 e 0,3 segundo. As sombras foram alinhadas às três bolinhas. As cores usam as variáveis do app, incluindo a aparência clara.

O intervalo é de **3.000 ms**, iniciado quando o loader é exibido, antes da entrada animada terminar. Depois desse intervalo, o loader é ocultado e o resumo aparece com uma transição suave. Não há botão ou tecla para encurtar o intervalo. As demais abas mantêm suas transições normais.

Passaram **49 testes automáticos**: regras financeiras, cliente, servidor, seis testes do controlador de transições e três testes do intervalo do loader. Eles conferem que o resumo não é liberado aos 2.999 ms, que o intervalo termina aos 3.000 ms e que cada visita tem seu próprio intervalo. Com movimento reduzido, as bolinhas ficam estáticas e o mesmo intervalo é preservado; a duração nessa preferência foi verificada por teste automático.

No navegador, em servidor de teste separado, foram conferidos os três círculos e as três sombras, a ausência da frase anterior, a animação em quadros sucessivos, o fechamento automático do loader e a chegada ao resumo com salário de teste de R$ 3.000,00. A entrada foi conferida em 1280 × 720 e novamente em 390 × 844 pixels, com retorno ao mesmo perfil sem duplicar salário. Trocar para Categorias não reapresenta o loader. Não foram registrados erros de console nesses fluxos. As capturas da prévia estão em `previa-loader.jpg` e `previa-loader-celular.jpg`, junto ao pacote do projeto.

## Acesso pela prévia do Live Server, em 6 de outubro de 2026

O erro ao ler a resposta foi relacionado ao endereço informado pelo usuário, `http://127.0.0.1:5500/dist/index.html`: esse servidor disponibiliza os arquivos da interface, mas não executa a API de perfis. O aplicativo completo é servido na porta 4173.

A prévia local de `dist/index.html` agora mostra uma orientação com link para o aplicativo completo. Enviar o formulário nessa prévia preserva os campos, foca o link e não envia o cadastro para o servidor de arquivos. O cliente também identifica respostas HTML e métodos indisponíveis, mantendo uma mensagem diferente para respostas JSON interrompidas ou inválidas.

Passaram 52 testes automáticos, incluindo três novos testes para HTML, respostas vazias de prévias sem API e JSON malformado sem repetição automática do cadastro. No navegador, a orientação e a preservação dos campos foram conferidas na porta 5500. Em servidor de teste separado na porta 4174, um perfil fictício com salário informado como `30000` abriu o resumo após o loader, com uma única entrada e saldo de R$ 30.000,00, sem erros de console. Nenhum perfil de uso foi criado ou alterado nessa verificação.

## Preparação Neon e Vercel, em 6 de outubro de 2026

Passaram **63 testes automáticos**. O driver oficial `@neondatabase/serverless` foi exercitado com PostgreSQL em memória (PGlite), usando o formato HTTP do driver, sem consultar contas externas nem enviar dados de uso. As consultas testadas são as mesmas usadas em produção.

As verificações incluem perfis com nomes iguais, parâmetros com aspas sem injeção de SQL, preservação dos hashes de acesso, duas instâncias HTTP compartilhando o banco, salário de R$ 3.000,00 e despesa de R$ 1.200,00 resultando em saldo de R$ 1.800,00, disputa entre duas gravações da mesma revisão, respostas 409, falhas 503 sem credenciais e recusa de criar um SQLite temporário na Vercel.

A migração foi testada com registros fictícios em um SQLite com WAL ativo. A cópia de segurança incluiu os registros confirmados, a importação preservou o perfil e a revisão, repetir o mesmo lote preservou os dados e um conflito impediu a gravação de todo o lote. A verificação prévia não enviou o nome nem o conteúdo financeiro dos perfis ao destino.

O cliente foi verificado para limites de tamanho informados pelo servidor e para erros 413 em HTML retornados pela plataforma. As verificações de persistência local e das animações continuam passando.

A preparação para publicação copia uma lista de arquivos da aplicação para uma pasta nova, sem banco local, backups ou credenciais. O teste confirmou que arquivos privados e sobras de uma publicação anterior não entram no novo conjunto. O empacotador Node da Vercel foi executado nessa pasta limpa e produziu uma função Node.js 24 com os arquivos da interface e o armazenamento Neon, sem arquivos privados. Isso verifica o pacote; o roteamento e a conexão em uma implantação real ainda precisam ser conferidos.

**Limite da verificação:** a conta Vercel pôde ser consultada, mas a criação do projeto pela conexão disponível foi recusada com erro 403 de permissão. A tentativa de login não gerou credenciais no computador. O arquivo `conectar-vercel.cmd` permite concluir essa etapa diretamente pelo usuário. Não houve conexão com um Neon real, transferência de perfis de uso ou publicação nesta etapa. Os passos estão em `PUBLICACAO.md`.

## Vínculo e primeira implantação real, em 6 de outubro de 2026

O acesso concluído pelo usuário foi confirmado pela CLI. O projeto `carlos-eduardocs/finance-app` foi criado e vinculado à pasta FinanceApp, no plano Vercel Hobby, com Node.js 24. Os 63 testes automáticos passaram novamente na revisão.

A primeira implantação com preset Other falhou porque a plataforma procurou a função dentro de `api/`. A configuração foi corrigida com `"framework": "node"`. A prévia `https://finance-n9k7rybn7-carlos-eduardocs.vercel.app` passou a READY e o build confirmou `server.mjs` como entrada. O teste de preparação limpa passou após essa mudança. A prévia mantém a proteção padrão da Vercel.

A criação do banco `finance-app-db`, solicitada no plano `free_v3`, região `gru1`, com autenticação adicional desativada, parou em `integration_terms_acceptance_required`. O titular precisa aceitar os termos antes de a integração provisionar o banco. Nenhum perfil financeiro de uso foi transferido nesta etapa. A migração de estrutura e a verificação de salvamento real permanecem pendentes.

As consultas de HTTP autenticado à prévia expiraram (30 s e 45 s). As consultas sem autenticação alcançaram a proteção padrão com redirecionamento 302. Os registros de requisição mostraram respostas 500 na camada estática, sem registros de execução da função; isso não comprova erro nas rotas da aplicação. A CLI 62.4 também repassou indevidamente `--global-config` ao curl externo. A alternativa de criar um link temporário de acesso foi recusada pela revisão automática por ampliar o acesso à prévia, e não foi executada. A verificação completa de páginas, API e salvamento publicado continua pendente.

O aplicativo local permaneceu disponível, com `/api/health` retornando 200 e `{ "ok": true }`. Os arquivos `.env.local`, `.cache/vercel/auth.json`, `data/` e `work/` continuam excluídos do Git. Nenhuma regra de proteção foi removida.

## Publicação e Neon reais, em 7 de outubro de 2026

O titular concluiu os termos do Neon. O recurso `finance-app-db` foi provisionado no plano Free (`free_v3`), na região `gru1`, e a migração de estrutura e a verificação de conexão foram concluídas sem registros de exemplo no banco principal.

Após autorização específica, foi criado o banco lógico `finance_app_preview`, no mesmo recurso Neon, com uma credencial exclusiva. A tentativa de ler a tabela principal com essa credencial foi recusada com código PostgreSQL 42501. As 15 variáveis de banco usadas pela integração foram separadas por ambiente: Preview somente com a conexão de testes, produção e desenvolvimento preservados. As variáveis de Preview foram armazenadas como Secret, sem valores em comandos, documentação ou Git.

A inicialização hospedada exigiu um ajuste adicional: aguardar o callback de `listen()` durante a importação impedia o carregamento, e a tentativa de exportar uma instância HTTP ainda não respondeu corretamente na plataforma. A versão final exporta diretamente o listener assíncrono de requisições, sem escutar uma porta durante a importação. O runtime nativo da Vercel cuida da porta. O novo teste isolado confirma importação sem `listen()`, página e módulos com MIME correto, HEAD, cabeçalhos de segurança, API privada e recusa de armazenamento local na nuvem sem configuração de banco.

Os **64 testes automáticos passaram** após a correção final. A prévia protegida `https://finance-ah6ks8bv8-carlos-eduardocs.vercel.app` respondeu 200 para página, JavaScript, CSS e `/api/health`. A verificação HTTP usou a autorização OIDC existente; nenhum link temporário de compartilhamento foi criado e a proteção da prévia permaneceu ativa.

Na API real do Preview, um perfil fictício foi criado com salário de R$ 3.000,00 (201), recebeu despesa paga de R$ 1.200,00 (200) e apresentou saldo de R$ 1.800,00. Um segundo cliente carregou a mesma revisão e os mesmos dados; uma gravação antiga recebeu 409; acesso sem chave recebeu 401; outro perfil de mesmo nome permaneceu independente. A leitura direta do banco de testes confirmou somente o hash da chave, sem o token original no registro. Durante esse teste, o banco principal continuou vazio.

No navegador da prévia, foram conferidos boas-vindas, nome e salário, exibição do loader, resumo, inclusão de despesa e status Sincronizado. Após recarregar e retornar ao perfil, os valores continuaram salvos, com uma única entrada de salário. A captura `finance-app-preview.jpg` usa somente dados fictícios do ambiente de testes.

A conferência final encontrou **seis perfis locais**, em vez dos cinco da primeira leitura. O servidor local foi identificado pela porta, executável e comando, e pausado antes da transferência. A migração criou um backup SQLite consistente, importou os seis registros em uma operação e verificou seis idênticos, zero novos e zero conflitos. IDs, hashes e revisões foram preservados. O original e o backup em `data/backups/` continuam no computador. O servidor local foi reiniciado com Neon e `/api/health` respondeu 200.

A produção `dpl_4ySxxLqQp1iNVqKhHKrgyFTW9pYf` foi publicada a partir de uma pasta limpa, sem banco local ou credenciais. O endereço definitivo [FinanceApp](https://finance-app-tau-mauve.vercel.app) respondeu publicamente 200 para boas-vindas, os cinco módulos JavaScript, CSS e `/api/health` com `{ "ok": true }`. Sem chave, `/api/profile` respondeu 401; pedidos ao SQLite local e ao arquivo de ambiente foram recusados (404 e 403).

As etapas anteriores deste arquivo descrevem o estado de cada revisão na época. As pendências de termos, provisionamento, conexão, testes publicados e transferência registradas anteriormente foram resolvidas nesta etapa. Não houve mudança para planos pagos.

O link pessoal de um perfil local existente também foi carregado no domínio definitivo pelo navegador. O app recuperou os dados do Neon, removeu a chave da barra de endereço, manteve uma única entrada de salário e apresentou o mesmo resumo do acesso local. Nenhuma despesa ou salário fictício foi acrescentado a esse perfil. O navegador passou a lembrar o acesso no novo domínio.
