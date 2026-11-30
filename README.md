# Aurora Finance App — Controle financeiro pessoal

Aplicativo para uso pessoal e familiar, com contas independentes, e-mail e senha, visual em grafite, verde-lima e lilás e dados sincronizados entre aparelhos.

Ao abrir o endereço do projeto, o app mostra diretamente **Entrar**. Não existe uma página anterior de boas-vindas. Use **Criar conta** para cadastrar e-mail e senha, com confirmação da senha. Depois do primeiro cadastro, informe nome e salário uma única vez. Perfis já configurados abrem o resumo diretamente ao entrar; uma sessão ainda válida também pode abrir o resumo automaticamente.

O salário é registrado como entrada recebida no mês atual, e o resumo calcula o saldo e mostra a saudação conforme o horário do aparelho. Informe zero se não houver salário. Os perfis começam com categorias prontas e sem valores de demonstração. O bloqueio após cinco minutos de inatividade continua pedindo a mesma senha do cadastro.

O acesso adapta a composição desktop/mobile do [Login / SignUp Web & Mobile App Design, de Ibrahim Memon](https://www.figma.com/design/x2kjStJo8sBATq6AvlT4Y7/Login---SignUp-Web---Mobile-App-Design--Community-?node-id=0-1). A imagem de fundo e o ícone de e-mail estão salvos em dist/assets; a paleta de verde-lima e lilás, as moedas em reais, os gráficos e os elementos de entradas/despesas pertencem à adaptação do Aurora. Os elementos ilustrativos não representam os dados de um usuário. O formulário usa os campos e a autenticação existentes, com rótulos flutuantes.

A tipografia usa a fonte nativa da Apple (San Francisco/SF Pro) em sistemas Apple, SF Pro quando disponível localmente e Segoe UI no Windows, com alternativa genérica do sistema nos demais aparelhos. A mesma família é herdada por títulos, campos e botões em todas as telas. Os arquivos do pacote SF Pro não são incluídos na publicação, conforme a [licença da Apple](https://developer.apple.com/fonts/).

## Resumo financeiro

O resumo usa uma grade responsiva de cartões: saldo do mês, entradas recebidas por fonte, proporção da renda utilizada, saldo acumulado por dia, categorias e contas pendentes. As barras comparam entradas e saídas diárias. Somente registros pagos ou recebidos alteram o saldo realizado; os pendentes continuam separados. A opção “Ver valores por dia” abre uma tabela acessível com os dados do gráfico. Meses vazios e saldos negativos são representados sem valores de demonstração. A nova camada visual está em `dist/dashboard.css`, com tokens compartilhados em `dist/tokens.css` e decisões em `design.md`.

## Identidade visual das abas

Resumo, Movimentações, Categorias, Contas recorrentes e Meu perfil compartilham os elementos financeiros do login: moedas em reais, uma ilustração de gráfico no cabeçalho, detalhes em verde-lima nos cartões e botões. A composição se adapta ao celular e aos temas escuro e claro. As ilustrações são decorativas e não representam valores da conta; saldos e gráficos financeiros continuam sendo calculados a partir dos registros do perfil.

## Metas

A aba **Metas** reúne nome, valor desejado, prazo opcional, valor guardado, progresso, valor restante e sugestão mensal. A sugestão divide o valor restante pelos meses até o prazo, incluindo o mês atual, com arredondamento para cima em centavos. Uma meta sem prazo não sugere um valor mensal; um prazo vencido é sinalizado para revisão. Aportes acima do objetivo mantêm o valor real e mostram a meta concluída.

Os aportes são registros manuais de dinheiro já reservado. Eles não criam receitas ou despesas, não alteram o saldo e não movimentam dinheiro entre contas. Cada aporte guarda valor e data, com exclusão mediante confirmação para corrigir erros. Metas podem ser editadas ou excluídas. O histórico fica separado por perfil, sincroniza pela mesma API autenticada e participa dos backups.

O campo `goals` é uma extensão opcional do JSON do perfil; não exige migração SQL. Perfis e backups anteriores continuam válidos. Gravações antigas que omitem o campo preservam as metas existentes; uma lista explícita substitui as metas, respeitando a revisão do perfil. Restaurar um backup antigo sem metas limpa as metas após a confirmação que informa a substituição. Publique frontend e servidor juntos; abas antigas devem ser recarregadas para ler os novos dados. Uma reversão não remove os dados salvos, mas versões anteriores sem suporte ao campo podem exigir reaplicar esta versão para abrir esses perfis.

Limites: 100 metas por perfil, 1.000 aportes por meta e os mesmos limites de valor por meta e de tamanho de perfil já usados na sincronização. A camada visual está em `dist/goals.css`.

## Ocultar valores

O botão de olho junto ao título de cada aba alterna entre mostrar e ocultar valores monetários e percentuais financeiros. Gráficos de atividade, saldo e categorias recebem um marcador “Valores ocultos”; barras de progresso e o indicador de renda utilizada também deixam de mostrar os dados enquanto a opção estiver ativa. Datas, nomes e contagens continuam legíveis.

A preferência é um booleano local (`aurora.hide-values`) por navegador, mantido ao navegar e recarregar. Nenhum valor financeiro é guardado nessa preferência ou enviado ao servidor ao alterná-la. Navegadores com armazenamento bloqueado continuam permitindo a alternância durante a sessão.

Campos de salário, valor e objetivo usam caracteres protegidos enquanto os valores estão ocultos. Alternar o olho no perfil preserva nome, salário e foto ainda não salvos. Cálculos, dados do perfil e arquivos de exportação continuam usando os valores reais; o recurso oferece privacidade visual, sem substituir o bloqueio por inatividade.

## Movimento das telas

As telas de login, cadastro e informações e as cinco abas — **Resumo, Movimentações, Categorias, Contas recorrentes e Meu perfil** — usam transições suaves. Se você mudar de aba rapidamente, a última escolha determina a tela aberta.

Depois de confirmar o formulário de nome e salário, aparece um loader com três bolinhas douradas que saltam sobre suas sombras. Ele dura **3 segundos**, contados desde sua exibição, e abre o resumo automaticamente. O perfil já está salvo antes dessa animação. O loader aparece somente nessa passagem do formulário para o resumo; trocar de aba usa as transições suaves comuns.

Se o aparelho estiver configurado para reduzir movimento, as bolinhas ficam estáticas e o intervalo de 3 segundos é preservado. Há uma indicação de carregamento para leitores de tela.

## Seu caixa do mês

O salário informado no cadastro já aparece no resumo. Use **Outra entrada** para trabalho extra, vendas e outros recebimentos, e **Adicionar despesa** para contas e gastos. O atalho **Adicionar salário** registra um novo recebimento de salário quando você precisar.

O app soma todas as entradas recebidas, subtrai as despesas pagas e atualiza o **saldo do mês** automaticamente. Por exemplo: salário de R$ 3.000,00 + outra entrada de R$ 500,00 − despesas de R$ 1.200,00 = saldo de R$ 2.300,00.

Valores marcados como pendentes só entram nessa conta após confirmar o recebimento ou pagamento. O resumo considera o mês selecionado. Editar ou excluir um lançamento também recalcula os totais.

## Organização do código

- `dist/index.html`, `dist/styles.css` e `dist/app.mjs`: telas, aparência e interação no navegador.
- `dist/motion.mjs`: transições de telas e intervalo de três segundos do loader.
- `dist/model.mjs`: validação e regras de categorias, movimentações, recorrências e backups.
- `dist/client.mjs`: acesso por link pessoal e comunicação com o servidor.
- `server.mjs`: servidor HTTP nativo, reconhecido pela Vercel.
- `storage/`: armazenamento SQLite local e Neon PostgreSQL, com atualização por revisão.
- `scripts/`: preparação do Neon, verificação da conexão e migração dos perfis locais.
- `vercel.json`: configuração de publicação e inclusão dos arquivos da interface.
- `tests/`: verificações automáticas.
- `data/`: dados de uso, excluídos do controle de versão.

No computador, o servidor aceita requisições de até 12,5 MB. Na Vercel, cada perfil precisa caber em aproximadamente 4 MB, incluindo seus lançamentos e foto. O cliente recebe esse limite e avisa antes de enviar alterações ou importar um backup grande demais. As chaves de acesso seguem em cabeçalhos de autorização; parâmetros na URL não concedem acesso pela API. Scripts são carregados do próprio projeto e as cores dos gráficos usam atributos de estilo permitidos pela política de conteúdo.
