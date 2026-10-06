# Publicar o FinanceApp com Vercel e Neon

O código foi atualizado diretamente nesta pasta. Ele mantém os perfis sem senha, os links pessoais, as regras financeiras e as animações existentes. A hospedagem e a conexão com o banco exigem uma conta Vercel autorizada e um banco Neon conectado ao projeto.

## Estado desta preparação

- Implementado: driver oficial Neon, consultas parametrizadas, atualização por revisão, respostas sem dados de credenciais e verificação real do banco em `/api/health`.
- Implementado: migração SQLite → PostgreSQL, com cópia de segurança consistente e preservação dos hashes de acesso e das revisões.
- Verificado: 63 testes, incluindo o driver Neon executando consultas em PostgreSQL em memória e a preparação de arquivos para publicação.
- Pendente: autorização efetiva da ferramenta de publicação, criação e vínculo do projeto, provisionamento do Neon, verificação da conexão real e publicação. A tentativa de login não gerou credenciais no computador; a conexão disponível continua recusando a criação do projeto com erro 403.
- Nenhum dado financeiro de uso foi enviado ao Neon nesta preparação.

## Conectar as contas e o banco

Use o plano pessoal gratuito da Vercel e selecione o plano Free do Neon. Não é necessário informar cartão para o fluxo gratuito; se a plataforma apresentar contratação ou mudança de plano, confira antes de aceitar.

No terminal nesta pasta, com Node.js 24:

```text
npm ci
npx vercel login
npx vercel link --yes --scope carlos-eduardocs --project finance-app
npx vercel integration guide neon
npx vercel integration add neon --scope carlos-eduardocs
```

Para concluir o acesso usado pelo Codex, abra `conectar-vercel.cmd` nesta pasta e complete **Allow Access** no navegador. Aguarde a mensagem **Acesso concluído** na janela. Esse arquivo guarda o acesso privado em `.cache/vercel`, excluído do Git e da publicação. Não cria o banco nem publica o app sozinho. Os comandos manuais acima usam o acesso padrão da CLI; o Codex usa a mesma CLI com `--global-config .cache/vercel`.

Conecte o banco ao projeto `finance-app`. A integração pode solicitar autorização no navegador. Escolha uma região disponível próxima à região da função, configurada em São Paulo (`gru1`). Se Neon não oferecer uma região próxima no plano escolhido, ajuste `regions` em `vercel.json` para aproximar o servidor do banco.

Também é possível criar o banco em **Storage → Create Database → Neon**, no painel da Vercel, e conectá-lo ao mesmo projeto.

Depois de concluir o vínculo, puxe as variáveis privadas:

```text
npx vercel env pull .env.local --yes
```

Verifique apenas se a chave `DATABASE_URL` ou `POSTGRES_URL` está presente. Não publique nem envie o conteúdo de `.env.local` para o Git. A conexão deve usar `sslmode=require` ou `sslmode=verify-full` e permanecer somente no servidor. O projeto carrega `.env.local` explicitamente nos comandos locais.

## Preparar e verificar o PostgreSQL

Após conectar o projeto e verificar as variáveis:

```text
npm run db:migrate
npm run db:check
```

O primeiro comando cria a tabela `finance_profiles` se ela ainda não existe; não adiciona exemplos. O segundo confirma que o banco e a tabela podem ser acessados. Uma falha preserva o SQLite local e não muda automaticamente para outro armazenamento.

Para prévias de teste, use uma branch separada do Neon com dados fictícios. Configure a conexão de desenvolvimento/prévia para essa branch e a conexão de produção para o banco da família.

## Levar os perfis existentes para a nuvem

Antes da migração, guarde o link pessoal de cada perfil e encerre o servidor local para evitar novas alterações durante a transferência. O servidor armazena apenas hashes das chaves; ele não consegue recriar um link perdido.

Verifique os perfis e possíveis conflitos:

```text
npm run db:import:check
```

Essa verificação não altera os bancos e envia ao destino somente IDs e hashes, comparando os registros localmente. Quando o destino estiver correto, a migração dos registros financeiros é feita explicitamente por:

```text
npm run db:import
```

O comando cria uma cópia de segurança em `data/backups/`, incluindo registros confirmados presentes no WAL, e importa todos os perfis em uma única operação. O banco original e a cópia permanecem no computador. Repetir a importação dos mesmos registros é permitido; um perfil diferente, um token de outro perfil ou uma revisão mais recente no destino impede a gravação de todo o lote.

O comando verifica o resultado após a gravação. Se a conexão cair e a confirmação não chegar, execute novamente `db:import:check` antes de repetir a importação.

Cada perfil deve caber em aproximadamente 4 MB para sincronizar pela Vercel. Esta migração automática também limita o conjunto de perfis a 8 MB por lote. Os limites são conferidos antes da transferência; um conjunto maior exige uma migração específica. Nunca exclua a cópia local para contornar uma falha.

## Publicar e conferir

Sem um frontend separado, a Vercel identifica `server.mjs` como servidor HTTP nativo. `vercel.json` inclui `dist/` no pacote da função. Não configure apenas `dist/` como saída de um site estático, pois o app precisa da API para salvar os dados.

Prepare uma pasta limpa para cada publicação:

```text
npm run publish:prepare
```

O comando mostra o caminho de uma nova pasta em `work/`, contendo apenas os arquivos da aplicação e os IDs de vínculo com a Vercel. O banco SQLite, suas cópias, arquivos de ambiente e credenciais ficam fora dessa pasta. Faça as alterações na pasta principal `FinanceApp` e prepare uma nova cópia quando quiser publicar outra versão.

Primeiro publique uma prévia para verificação:

```text
npx vercel deploy "CAMINHO-MOSTRADO-PELO-COMANDO" --scope carlos-eduardocs
```

Confirme a resposta `{ "ok": true }` em `/api/health`. Na prévia com banco de teste, crie um perfil fictício com salário de R$ 3.000,00, registre uma despesa de R$ 1.200,00 e abra seu link pessoal em outro aparelho: o saldo deve ser R$ 1.800,00. Faça uma edição e confirme que ambos carregam a nova versão.

Depois de conferir os dados e a conexão de produção:

```text
npx vercel deploy "CAMINHO-MOSTRADO-PELO-COMANDO" --prod --scope carlos-eduardocs
```

Use o endereço de produção nos seus aparelhos. Para preservar o acesso a um perfil migrado, abra o novo endereço com o mesmo trecho `#perfil=...` do link pessoal antigo; depois copie o novo link em **Meu perfil**. O navegador volta a lembrar o perfil nesse novo endereço. Informar novamente o nome cria um perfil independente.

## Referências oficiais

- [Servidor HTTP Node.js na Vercel](https://vercel.com/docs/functions/runtimes/node-js)
- [Limite de requisições e respostas da Vercel](https://vercel.com/docs/functions/limitations)
- [Driver PostgreSQL oficial do Neon](https://github.com/neondatabase/serverless)
