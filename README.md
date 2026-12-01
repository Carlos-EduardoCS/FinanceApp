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

A preferência é um booleano local (`aurora.hide-values`) por navegador, mantido ao navegar e recarregar. Sem preferência salva, com um valor inválido ou com armazenamento bloqueado, os valores começam ocultos. Uma escolha explícita por mostrar continua sendo respeitada. Nenhum valor financeiro é guardado nessa preferência ou enviado ao servidor ao alterná-la. Navegadores com armazenamento bloqueado continuam permitindo a alternância durante a sessão.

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
- `dist/motion.mjs`: transições de telas e intervalo de 2,5 segundos do loader.
- `dist/model.mjs`: validação e regras de categorias, movimentações, recorrências e backups.
- `dist/client.mjs`: acesso por link pessoal e comunicação com o servidor.
- `server.mjs`: servidor HTTP nativo, reconhecido pela Vercel.
- `storage/`: armazenamento SQLite local e Neon PostgreSQL, com atualização por revisão.
- `scripts/`: preparação do Neon, verificação da conexão e migração dos perfis locais.
- `vercel.json`: configuração de publicação e inclusão dos arquivos da interface.
- `tests/`: verificações automáticas.
- `data/`: dados de uso, excluídos do controle de versão.

No computador, o servidor aceita requisições de até 12,5 MB. Na Vercel, cada perfil precisa caber em aproximadamente 4 MB, incluindo seus lançamentos e foto. O cliente recebe esse limite e avisa antes de enviar alterações ou importar um backup grande demais. As chaves de acesso seguem em cabeçalhos de autorização; parâmetros na URL não concedem acesso pela API. Scripts são carregados do próprio projeto e as cores dos gráficos usam atributos de estilo permitidos pela política de conteúdo.

## Recuperação de senha por Gmail

O login inclui **Esqueceu a senha?**. O usuário informa seu e-mail, recebe um link de uso único válido por 15 minutos e escolhe uma nova senha com confirmação. A troca encerra as sessões antigas sem alterar salário, perfil, lançamentos ou metas. É necessário entrar novamente. O cadastro continua sem verificação de e-mail.

O Gmail remetente precisa ter a verificação em duas etapas ativa e uma [senha de app do Google](https://myaccount.google.com/apppasswords). Não use a senha normal da conta. Na Vercel, abra o projeto **finance-app → Settings → Environment Variables** e adicione, no ambiente **Production**, com o tipo **Secret**:

- `GMAIL_USER`: endereço Gmail que enviará os links.
- `GMAIL_APP_PASSWORD`: senha de app de 16 letras; espaços entre os grupos podem ser mantidos.

Depois de salvar essas variáveis, publique uma nova versão para ativar o envio. Para uso local, as mesmas variáveis podem ficar no arquivo privado `.env.local`. Não coloque credenciais em `dist/`, no Git ou em mensagens de chat. O projeto inclui Nodemailer para SMTP com TLS em `smtp.gmail.com:465`; nenhum segredo é enviado ao navegador.

Sem remetente configurado, a recuperação informa indisponibilidade e não finge que enviou um link. Quando configurada, a confirmação é igual para e-mails cadastrados e desconhecidos. Falhas de entrega retornam essa mesma confirmação para proteger a privacidade; o servidor registra somente uma mensagem genérica, sem endereço, link ou senha, para diagnóstico. O aplicativo limita as tentativas usando o banco de dados.

O link guarda o token no fragmento `#redefinir=…`, removido da barra de endereço assim que a tela abre. O token fica somente na memória até a troca ou o retorno ao login. Recarregar a página exige abrir novamente o link do e-mail. O servidor recebe o token exclusivamente no corpo JSON, armazena sua identificação como hash e consome o registro atomicamente para impedir reutilização, inclusive em solicitações simultâneas. A recuperação usa a tabela de verificação que já existia; não requer migração de esquema.

## Aplicativo instalável (PWA)

A abertura mostra **Aurora** com revelação por letras, passando de desfoque de 12px e deslocamento de 10px para texto nítido, inspirada no [Blur Reveal do Spell](https://spell.sh/docs/blur-reveal). O efeito foi adaptado ao CSS do projeto, sem adicionar React ou outra biblioteca. Cada letra revela em dois segundos com aceleração e desaceleração suaves; o intervalo de 100ms entre letras completa o ciclo em **2,5 segundos**. O carregamento acompanha esse tempo e restaura a conta em paralelo. O mesmo efeito aparece após o cadastro de nome e salário. A preferência de reduzir movimentos mostra o nome estático. O menu e o cabeçalho de acesso usam o mesmo ícone verde instalado na tela inicial.

Após entrar na conta, o menu, o título e os cartões do resumo aparecem gradualmente, com transparência e deslocamento de 8px. Cada item leva 500ms, com intervalo de 45ms entre os itens. Essa entrada também acompanha a restauração de uma sessão e a conclusão do cadastro. Filtros e atualizações de dados não repetem o efeito. A preferência de reduzir movimentos revela os itens imediatamente. O controlador de transições cancela a entrada com segurança ao sair ou bloquear o app.

Preparado para abrir em uma janela própria pela tela inicial, com foco em iPhone 13 e posteriores com iOS atualizado. No Safari, abra o endereço publicado, toque em **Compartilhar → Adicionar à Tela de Início** e confirme **Abrir como App**, quando disponível. No Android/Chrome, use **Instalar aplicativo** ou **Adicionar à tela inicial**. É necessário HTTPS; o endereço local funciona somente para testes no computador.

O login, a consulta e o salvamento precisam de internet. O service worker não armazena dados financeiros, senhas ou respostas da API e mostra somente uma página genérica quando o app é aberto sem conexão. Não há fila de lançamentos offline. O bloqueio por inatividade e a preferência de ocultar valores continuam ativos.

Novas versões mostram **Nova versão disponível** com as opções **Atualizar** e **Depois**. A atualização não recarrega automaticamente outras abas nem formulários em edição. Salve ou feche formulários antes de atualizar. Ao preparar uma publicação com `node scripts/prepare-deploy.mjs`, uma identificação dos arquivos públicos atualiza o service worker na cópia de publicação. Use sempre essa preparação para publicar; o código fonte mantém o marcador original.

O ícone usa a imagem enviada pelo usuário, com a letra em verde-lima sobre fundo preto. A imagem principal está em `dist/assets/icons/aurora-icon-1024.png`. Derivados incluídos: PNG de 192 × 192 e 512 × 512, ícone adaptável de 512 × 512 e `apple-touch-icon` de 180 × 180. O símbolo mantém espaço ao redor para recortes. A tela de abertura é controlada pelo sistema; nenhuma imagem de abertura personalizada foi adicionada. A referência e o prompt de edição estão em [design-system/aurora-icon.md](design-system/aurora-icon.md).

Antes da liberação, conferir instalação e uso em um iPhone real: abertura independente, sessão, bloqueio, teclado, gráficos, retorno de segundo plano e atualização. A preparação local não publica mudanças na Vercel.
