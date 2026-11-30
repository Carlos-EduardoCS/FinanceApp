# Publicar o Aurora Finance App com Vercel e Neon

O código foi atualizado diretamente nesta pasta. Ele mantém os perfis sem senha, os links pessoais, as regras financeiras e as animações existentes. A hospedagem e a conexão com o banco exigem uma conta Vercel autorizada e um banco Neon conectado ao projeto.

## Estado confirmado em 7 de outubro de 2026

- Endereço de uso: [Aurora Finance App](https://finance-app-tau-mauve.vercel.app).
- Projeto Vercel `carlos-eduardocs/finance-app`, plano Hobby, Node.js 24 e função em São Paulo (`gru1`).
- Neon `finance-app-db` no plano Free, conectado e com a tabela `finance_profiles` preparada. Os termos foram aceitos pelo titular.
- Produção e desenvolvimento usam o banco principal. Preview usa o banco lógico separado `finance_app_preview` e uma credencial própria, guardada de forma privada. Essa credencial não consegue ler os perfis principais.
- As configurações de banco de Preview foram separadas das de produção e armazenadas como Secret. Nenhum link público de acesso à prévia foi criado.
- Verificados 64 testes automáticos e o fluxo na prévia real: cadastro com salário, despesa, saldo, leitura em outro cliente, conflito de revisão e acesso privado. Página, arquivos e `/api/health` também responderam corretamente no endereço definitivo, sem autenticação Vercel.
- Migrados os seis perfis locais encontrados na leitura final. A verificação posterior confirmou seis perfis idênticos, nenhum novo e nenhum conflito. IDs, hashes de acesso e revisões foram preservados, com o SQLite original e uma cópia consistente mantidos no computador.
- O servidor local foi reiniciado com Neon e continua em `http://127.0.0.1:4173/`. Ele usa o mesmo banco da versão de produção.

## Conectar as contas e o banco

As contas e o banco já estão conectados, nos planos Hobby e Free. Os comandos desta seção documentam a instalação; não recrie o recurso existente para publicar uma nova versão.

No terminal nesta pasta, com Node.js 24:

```text
npm ci
npx vercel login
npx vercel link --yes --scope carlos-eduardocs --project finance-app
npx vercel integration guide neon
npx vercel integration add neon --scope carlos-eduardocs --name finance-app-db --plan free_v3 -m region=gru1 -m auth=false
```

Para concluir o acesso usado pelo Codex, abra `conectar-vercel.cmd` nesta pasta e complete **Allow Access** no navegador. Aguarde a mensagem **Acesso concluído** na janela. Esse arquivo guarda o acesso privado em `.cache/vercel`, excluído do Git e da publicação. Não cria o banco nem publica o app sozinho. Os comandos manuais acima usam o acesso padrão da CLI; o Codex usa a mesma CLI com `--global-config .cache/vercel`.

O titular já aceitou os termos do Neon e o recurso foi provisionado na região `gru1`. A integração mantém a autenticação adicional Neon desativada; o app usa seus próprios links pessoais.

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

O ambiente de testes atual usa um banco lógico separado, `finance_app_preview`, no mesmo recurso Neon Free, com usuário exclusivo. Todas as variáveis de banco de Preview apontam para esse banco; produção e desenvolvimento continuam com o banco principal. As credenciais locais de teste ficam em `.env.preview.local`, excluído do Git. Não substitua variáveis compartilhadas por meio de uma atualização que alcance todos os ambientes. Para separar um ambiente, use `vercel env add NOME preview --force` com o valor por stdin e confira os destinos antes de publicar.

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

O preset `"framework": "node"` em `vercel.json` seleciona o servidor HTTP nativo. Na hospedagem, `server.mjs` exporta o listener de requisições como função padrão; a Vercel cuida da porta. A importação não chama nem aguarda `listen()`. O preset Other não reconheceu a configuração na implantação real. `vercel.json` inclui `dist/` no pacote da função. Não configure apenas `dist/` como saída de um site estático, pois o app precisa da API para salvar os dados.

Prepare uma pasta limpa para cada publicação:

```text
npm run publish:prepare
```

O comando mostra o caminho de uma nova pasta em `work/`, contendo apenas os arquivos da aplicação e os IDs de vínculo com a Vercel. O banco SQLite, suas cópias, arquivos de ambiente e credenciais ficam fora dessa pasta. Faça as alterações na pasta principal `FinanceApp` e prepare uma nova cópia quando quiser publicar outra versão.

Primeiro publique uma prévia para verificação:

```text
npx vercel deploy "CAMINHO-MOSTRADO-PELO-COMANDO" --target preview --scope carlos-eduardocs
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
