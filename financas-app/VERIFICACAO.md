# Verificação da primeira versão

Verificado em 5 de outubro de 2026, usando Node.js 24.21 e Google Chrome, com dados criados exclusivamente para teste.

## Resultado

- 35 testes automáticos de regras financeiras, comunicação e servidor passaram.
- 12 verificações completas no navegador passaram.
- 2 verificações adicionais com falha de conexão simulada passaram.
- Nenhum erro de JavaScript ou de política de conteúdo nos fluxos normais verificados.

## Fluxos conferidos

Entrada somente com nome; perfil novo sem valores de exemplo; saudação correta de manhã, tarde e noite; cadastro, edição e exclusão de receitas e despesas; cálculo em centavos; confirmação de pendências; categorias personalizadas; proteção de categorias em uso; contas recorrentes sem duplicações; exclusão de uma ocorrência; pausa e retomada sem recriar meses pausados; atualização do nome e aparência; sincronização entre dois navegadores independentes pelo mesmo link; conflito de gravação sem sobrescrever a alteração anterior; exportação CSV; backup sem chave de acesso; importação em novo perfil; separação entre perfis com o mesmo nome; limpeza de filtros ao trocar perfil.

A navegação nas cinco telas foi conferida em uma janela de 390 × 844 pixels, incluindo foco por teclado no menu, formulários e preferência por movimento reduzido. A tela inicial também foi conferida em 1366 × 900 pixels.

As falhas simuladas confirmaram que um link pessoal continua utilizável após uma interrupção de conexão e que repetir uma importação mantém o perfil atual até a conclusão, reutilizando o perfil criado na primeira tentativa.

Os testes do servidor confirmaram a persistência após reiniciar, a separação por chave de acesso e a recusa de alterações inválidas ou de versões antigas.

## Limite desta entrega

A verificação entre aparelhos foi feita com duas sessões independentes conectadas ao servidor local. O código de sincronização está implementado; não houve publicação em um serviço na internet nem contratação de hospedagem. As instruções de rede local e de armazenamento persistente estão em README.md.
